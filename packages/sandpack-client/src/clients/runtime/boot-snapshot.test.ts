/** @rstest-environment jsdom */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  type MockInstance,
  rs,
} from "@rstest/core";

import type { SandpackFS, SandpackFSListener } from "../../fs/SandpackFS";
import type { ClientOptions, SandpackTemplate } from "../../types";
import { SandpackRuntime } from "./index";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("SandpackRuntime boot snapshot & appPaths", () => {
  let client: SandpackRuntime | undefined;
  let port: { close: Mock };
  let changeListeners: Set<SandpackFSListener>;
  let files: Record<string, string>;
  let filesystem: {
    connectRemote: Mock;
    exists: Mock;
    readFile: Mock;
    list: Mock;
    onChange: Mock;
    dispose: Mock;
  };
  let frameWindow: { postMessage: Mock };
  let frame: HTMLIFrameElement;
  let warnings: MockInstance;
  let errors: MockInstance;
  const originalWorker = globalThis.Worker;
  const originalMessageChannel = globalThis.MessageChannel;

  beforeEach(() => {
    globalThis.Worker = rs.fn().mockImplementation(() => ({
      postMessage: rs.fn(),
      terminate: rs.fn(),
    }));
    globalThis.MessageChannel = rs.fn().mockImplementation(() => ({
      port1: { close: rs.fn() },
      port2: { close: rs.fn() },
    }));
    warnings = rs.spyOn(console, "warn").mockImplementation(() => {});
    errors = rs.spyOn(console, "error").mockImplementation(() => {});
    port = { close: rs.fn() };
    changeListeners = new Set();
    files = {
      "/package.json": JSON.stringify({ dependencies: { react: "19.1.0" }, main: "/src/App.tsx" }),
      "/src/App.tsx": "export const App = () => 'v1';",
    };
    filesystem = {
      connectRemote: rs.fn().mockResolvedValue(port),
      exists: rs.fn(async (path: string) => path in files),
      readFile: rs.fn(async (path: string) => {
        if (!(path in files)) throw new Error(`ENOENT: ${path}`);
        return files[path];
      }),
      list: rs.fn(async () => Object.keys(files).sort()),
      onChange: rs.fn((cb: SandpackFSListener) => {
        changeListeners.add(cb);
        return () => changeListeners.delete(cb);
      }),
      dispose: rs.fn(),
    };
    frameWindow = { postMessage: rs.fn() };
    const attributes = new Map<string, string>();
    frame = {
      contentWindow: frameWindow,
      set src(_url: string) {},
      setAttribute: (key: string, value: string) => attributes.set(key, value),
      getAttribute: (key: string) => attributes.get(key) ?? null,
    } as unknown as HTMLIFrameElement;
  });

  afterEach(() => {
    client?.destroy();
    client = undefined;
    warnings.mockRestore();
    errors.mockRestore();
    globalThis.Worker = originalWorker;
    globalThis.MessageChannel = originalMessageChannel;
  });

  const mount = (
    options: ClientOptions = {},
    template: SandpackTemplate = "create-react-app",
  ) => {
    client = new SandpackRuntime(
      frame,
      {
        fs: filesystem as unknown as SandpackFS,
        template,
      },
      {
        bundlerURL: "https://host.example/sandpack/",
        babelWorkerURL: "/babel-worker.js",
        ...options,
      },
    );
    return client;
  };

  const sendInitialized = () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frameWindow as unknown as Window,
        data: {
          codesandbox: true,
          $id: client!.iframeProtocol.channelId,
          type: "initialized",
        },
      }),
    );
  };

  const lastRegistration = () => {
    const regs = frameWindow.postMessage.mock.calls
      .map(([msg]) => msg)
      .filter((msg) => msg.type === "register-frame");
    return regs[regs.length - 1];
  };

  it("invalidates bootSnapshotPromise when fs.onChange fires before initialized", async () => {
    mount();
    await flush(); // let initial prewarm collect v1

    files["/src/App.tsx"] = "export const App = () => 'v2';";
    changeListeners.forEach((cb) => cb({ path: "/src/App.tsx", external: false }));

    sendInitialized();
    await flush();

    const reg = lastRegistration();
    const appEntry = reg.fsSnapshot.find(
      (e: { path: string }) => e.path === "/app/src/App.tsx",
    );
    expect(appEntry?.content).toBe("export const App = () => 'v2';");
  });

  it("invalidates an in-flight bootSnapshotPromise when notifyFilesChanged fires mid-snapshot", async () => {
    const firstList = deferred<string[]>();
    let listCalls = 0;
    filesystem.list.mockImplementation(() => {
      listCalls++;
      if (listCalls === 1) return firstList.promise;
      return Promise.resolve(Object.keys(files).sort());
    });

    mount();
    // Mutate while the first prewarm list() is still in flight.
    files["/src/App.tsx"] = "export const App = () => 'updated-mid-flight';";
    client!.notifyFilesChanged(["/src/App.tsx"]);

    sendInitialized();
    // Resolve the stale first list — generation mismatch must force a fresh snapshot.
    firstList.resolve(["/package.json", "/src/App.tsx"]);
    await flush();
    await flush();

    const reg = lastRegistration();
    const appEntry = reg.fsSnapshot.find(
      (e: { path: string }) => e.path === "/app/src/App.tsx",
    );
    expect(appEntry?.content).toBe("export const App = () => 'updated-mid-flight';");
    expect(listCalls).toBeGreaterThanOrEqual(2);
  });

  it("does not permanently cache a transient fs.list() rejection", async () => {
    let listCalls = 0;
    filesystem.list.mockImplementation(() => {
      listCalls++;
      if (listCalls === 1) return Promise.reject(new Error("transient list error"));
      return Promise.resolve(Object.keys(files).sort());
    });

    mount();
    await flush(); // first prewarm fails and clears bootSnapshotPromise

    sendInitialized();
    await flush();

    const reg = lastRegistration();
    expect(reg).toBeDefined();
    expect(reg.appPaths).toContain("/app/src/App.tsx");
    expect(listCalls).toBe(2);
  });

  it("preserves top-level /app/ directory paths in appPaths without double-prefix stripping", async () => {
    files["/app/logo.png"] = "png-bytes";
    files["/app/page.tsx"] = "export default function Page() { return null; }";

    mount();
    sendInitialized();
    await flush();

    const reg = lastRegistration();
    expect(reg.appPaths).toContain("/app/app/logo.png");
    expect(reg.appPaths).toContain("/app/app/page.tsx");
    expect(reg.appPaths).not.toContain("/app/logo.png");
  });

  it("bounds total collectBootSnapshot payload to 8 MiB", async () => {
    const chunk = "a".repeat(400 * 1024); // 400 KiB per file (under 512 KiB per-file limit)
    for (let i = 0; i < 30; i++) {
      files[`/src/file-${String(i).padStart(2, "0")}.ts`] = chunk; // 12 MiB total
    }

    mount();
    sendInitialized();
    await flush();

    const reg = lastRegistration();
    const totalChars = (reg.fsSnapshot as Array<{ content: string }>).reduce(
      (sum, entry) => sum + entry.content.length,
      0,
    );
    expect(totalChars).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(totalChars).toBeGreaterThan(7 * 1024 * 1024);
  });

  it("skips reading workspace source files when options.fsSnapshot is supplied", async () => {
    files["/src/Other.tsx"] = "export const Other = 1;";
    const explicitSnapshot = [{ path: "/app/src/App.tsx", content: "explicit" }];

    mount({ fsSnapshot: explicitSnapshot });
    sendInitialized();
    await flush();

    const reg = lastRegistration();
    expect(reg.fsSnapshot).toEqual(explicitSnapshot);
    expect(reg.appPaths).toContain("/app/src/Other.tsx");

    // Only /package.json should have been read; source files were NOT redundantly read.
    const readPaths = filesystem.readFile.mock.calls.map(([p]) => p);
    expect(readPaths).toEqual(["/package.json"]);
  });
});
