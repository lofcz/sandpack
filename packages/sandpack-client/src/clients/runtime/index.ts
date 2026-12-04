import { dequal as deepEqual } from "dequal";

import type { SandpackMessage } from "../..";
import { nullthrows } from "../..";
import { createError } from "../..";
import type { SandpackFS } from "../../fs/SandpackFS";
import type {
  BundlerState,
  ClientOptions,
  FsSnapshot,
  ListenerFunction,
  SandboxSetup,
  SandpackError,
  SdkIntegrity,
  UnsubscribeFunction,
} from "../../types";
import { SandpackLogLevel } from "../../types";
import { extractErrorDetails, createPackageJSON } from "../../utils";
import { SandpackClient } from "../base";
import { createSandboxedIframe, ensureSandboxed } from "../iframe-factory";

import Protocol from "./file-resolver-protocol";
import {
  codeSandboxExportAllowed,
  notifyCodeSandboxExportRefused,
} from "./gestureGate";
import { IFrameProtocol } from "./iframe-protocol";
import { handleImmutableFetch } from "./immutable-fetch-protocol";
import { BOOT_NONCE_PARAM, InitializationGuard } from "./initialization-guard";

/**
 * Boot nonces issued per iframe element, shared by the clients that drive it
 * one after another: a new client must recognise the page of the navigation its
 * predecessor started as an overtaken one, not as a rogue boot.
 */
const bootNoncesByFrame = new WeakMap<HTMLIFrameElement, Set<string>>();
function issuedBootNonces(iframe: HTMLIFrameElement): Set<string> {
  let issued = bootNoncesByFrame.get(iframe);
  if (!issued) bootNoncesByFrame.set(iframe, (issued = new Set()));
  return issued;
}
import { EXTENSIONS_MAP } from "./mime";
import type {
  IPreviewRequestMessage,
  IPreviewResponseMessage,
} from "./types";
import { CHANNEL_NAME, type SandpackRuntimeMessage } from "./types";
import { getExtension, getTemplate } from "./utils";

/**
 * Default boot deadline. A choice, not a measurement: long enough for a cold
 * download of the bundler on a slow connection, short enough to name the
 * failure before a host's own build watchdog reports a vaguer one.
 */
const BOOT_TIMEOUT_MS = 30_000;

/** Why a Worker fired `error`: a script that failed to load carries no message. */
const describeWorkerError = (event: ErrorEvent): string => {
  if (!event.message) return "the script could not be loaded or started";
  return event.filename
    ? `${event.message} (${event.filename}:${event.lineno}:${event.colno})`
    : event.message;
};

const SUFFIX_PLACEHOLDER = "-{{suffix}}";

const BUNDLER_URL =
  process.env.CODESANDBOX_ENV === "development"
    ? "http://localhost:3000/"
    : `https://${process.env.PACKAGE_VERSION?.replace(
        /\./g,
        "-",
      )}${SUFFIX_PLACEHOLDER}-sandpack.codesandbox.io/`;

// ── R3-367 — the getCodeSandboxURL gesture gate (see gestureGate.ts) ─────────

export {
  codeSandboxExportAllowed,
  notifyCodeSandboxExportRefused,
} from "./gestureGate";

export class SandpackRuntime extends SandpackClient {
  fileResolverProtocol?: Protocol;
  immutableFetchProtocol?: Protocol;
  bundlerURL: string;
  bundlerState?: BundlerState;
  errors: SandpackError[];

  selector!: string;
  element: Element;

  unsubscribeGlobalListener: UnsubscribeFunction;
  unsubscribeChannelListener: UnsubscribeFunction;
  unsubscribeFsWatcher?: () => void;
  iframeProtocol: IFrameProtocol;
  fs: SandpackFS;
  /** Set once the teardown below has run, so a rogue document posting in a loop
   *  cannot re-run `destroy()` or re-fire the host callback. */
  private refusedBoot = false;
  private destroyed = false;
  private initializationVersion = 0;
  /** Parent-owned Babel transpiler worker, connected to the iframe by port. */
  private babelWorker: Worker | null = null;
  /** The worker whose port the registered frame holds; null while only warming. */
  private connectedBabelWorker: Worker | null = null;
  /** Boot-time text snapshot + `/app` path list shared by worker prewarm and `register-frame`. */
  private bootSnapshotPromise: Promise<{
    gen: number;
    fileNames: string[];
    fsSnapshot: FsSnapshot;
  }> | null = null;
  /** Monotonic counter incremented on every filesystem mutation to detect stale in-flight snapshots. */
  private fsMutationGen = 0;
  /** Deadline for the page of the latest navigation to boot. */
  private bootDeadline: ReturnType<typeof setTimeout> | null = null;
  /**
   * Which `initialized` messages this client will honour (R3-353). Armed by
   * {@link setLocationURLIntoIFrame} — i.e. by every navigation THIS CLIENT
   * causes — and spent when a boot arrives. A boot the host did not cause finds
   * nothing armed, which is the whole check. See `initialization-guard.ts` for
   * why the parent asks "did I put you there?" rather than "where are you?".
   */
  private readonly initGuard: InitializationGuard;

  constructor(
    selector: string | HTMLIFrameElement,
    sandboxSetup: SandboxSetup,
    options: ClientOptions = {},
  ) {
    super(selector, sandboxSetup, options);

    this.bundlerURL = this.createBundlerURL();

    this.bundlerState = undefined;
    this.errors = [];
    this.status = "initializing";
    this.fs = sandboxSetup.fs;
    this.subscribeToFsChanges();

    if (typeof selector === "string") {
      this.selector = selector;
      const element = document.querySelector(selector);

      nullthrows(element, `The element '${selector}' was not found`);

      this.element = element!;
      // Opaque-origin app iframe via the single factory (G1/T1). No
      // `allow-same-origin`: the iframe runs untrusted code at an opaque origin
      // so it can't read domain-scoped cookies, register service workers, or
      // touch shared storage on the bundler origin. The Babel worker that used
      // to require same-origin is now owned by the parent and reached over a
      // transferred `MessagePort` (see `createBabelWorkerPort`).
      this.iframe = createSandboxedIframe(document, this.options.stance);
      this.initializeElement();
    } else {
      this.element = selector;
      this.iframe = selector;
    }
    // Set-and-assert: a host-provided iframe is hardened here, and any iframe
    // (created or passed) is verified to carry no `allow-same-origin`.
    ensureSandboxed(this.iframe, this.options.stance);

    this.initGuard = new InitializationGuard(issuedBootNonces(this.iframe));
    this.setLocationURLIntoIFrame();

    this.iframeProtocol = new IFrameProtocol(this.iframe, this.bundlerURL);

    this.unsubscribeGlobalListener = this.iframeProtocol.globalListen(
      (mes: SandpackMessage) => {
        if (
          this.destroyed ||
          mes.type !== "initialized" ||
          !this.iframe.contentWindow
        ) {
          return;
        }
        // R3-353 — the re-register guard. A sandboxed frame may always navigate
        // ITSELF (no sandbox flag governs that), and after it does, the browsing
        // context is the same one: `iframe.contentWindow` returns the same
        // WindowProxy, so `IFrameProtocol`'s `evt.source !== this.frameWindow`
        // check still passes. Whatever document is in the frame now — the
        // policy-free baseline bundler document, or a page on an origin the app
        // chose — can therefore post `initialized` and be handed a FRESH fs port
        // and a fresh registration, inheriting this frame's grants.
        //
        // That is the escalation, and it is bigger than the CSP loss the finding
        // leads with: the CSP travels with the document, but so does the host
        // RELATIONSHIP, and the relationship is worth more.
        //
        // The host cannot read a cross-origin frame's location, so it cannot ask
        // "where are you?". It can ask "did I put you there?" — which is the same
        // question and one it can answer: every legitimate (re)boot follows a
        // navigation THIS CLIENT performed (the constructor, and the `refresh`
        // dispatch), both of which go through `setLocationURLIntoIFrame`.
        if (!this.consumeExpectedInitialization(mes.boot)) return;
        const version = ++this.initializationVersion;
        // this may not work with a boundedcontext, it may require an actual FS instance
        const remotePortPromise = this.fs.connectRemote();
        remotePortPromise.then(
          async (remotePort) => {
            try {
              if (
                this.destroyed ||
                version !== this.initializationVersion
              ) {
                remotePort.close();
                return;
              }
              const config = await this.computeInitConfig();
              if (
                this.destroyed ||
                version !== this.initializationVersion
              ) {
                remotePort.close();
                return;
              }
              /**
               * Lazy file resolution over the iframe protocol, backed by the
               * {@link SandpackFS} passed on construction. Created before `register`
               * so it's ready for the bundler's lazy file reads as soon as the
               * bundler has the fs port.
               */
              this.fileResolverProtocol = new Protocol(
                "fs",
                async (data) => {
                  if (data.method === "isFile") {
                    return this.sandboxSetup.fs.exists(data.params[0]);
                  } else if (data.method === "readFile") {
                    return this.sandboxSetup.fs.readFile(data.params[0]);
                  } else {
                    throw new Error("Method not supported");
                  }
                },
                this.iframeProtocol,
              );

              /**
               * Parent-side fetch + persistent cache for immutable module URLs.
               * The iframe's opaque origin has no storage, so it forwards these
               * here (see immutable-fetch-protocol.ts for the allowlist).
               */
              this.immutableFetchProtocol = new Protocol(
                "immutable-fetch",
                async (data) => {
                  if (data.method !== "fetch") {
                    throw new Error("Method not supported");
                  }
                  // params[1] is an optional `sha384-…` integrity the caller pins
                  // for this URL (SDK files); the cache verifies against it.
                  // Extra prefixes (e.g. Priprava `/sandpack-cdn/package/`) come
                  // from ClientOptions.immutableUrlPrefixes.
                  return handleImmutableFetch(
                    data.params[0],
                    data.params[1],
                    this.options.immutableUrlPrefixes,
                  );
                },
                this.iframeProtocol,
              );

              // The bundler watches the shared filesystem itself and self-triggers
              // its initial build and every rebuild — there is no `compile` message
              // anymore. It only needs the template/logLevel/recompileDelay once,
              // delivered here alongside the transferred fs port.
              // Spawn the Babel worker on the parent (real origin) and hand the
              // iframe the other end of the channel. Transferred alongside the fs
              // port as the second port in the handshake.
              const babelPort = this.createBabelWorkerPort();
              this.iframeProtocol.register(remotePort, config, babelPort);
            } catch (error) {
              remotePort.close();
              if (
                !this.destroyed &&
                version === this.initializationVersion
              ) {
                console.error(
                  "[Sandpack] Failed to register frame",
                  error,
                );
              }
            }
          },
          (error) => {
            if (
              !this.destroyed &&
              version === this.initializationVersion
            ) {
              console.error(
                "[Sandpack] Failed to connect filesystem",
                error,
              );
            }
          },
        );
      },
    );

    this.unsubscribeChannelListener = this.iframeProtocol.channelListen(
      (mes: SandpackMessage) => {
        switch (mes.type) {
          case "request-refresh": {
            // A request never grants a self-navigation: the host navigates to
            // its own configured URL and only then arms the next boot.
            // Coalesce requests while that navigation is pending: the old
            // document must not accumulate registration credits by spamming.
            if (this.initGuard.pending === 0) {
              this.dispatch({ type: "refresh" });
            }
            break;
          }
          case "start": {
            this.errors = [];
            break;
          }
          case "status": {
            this.status = mes.status;
            break;
          }
          case "action": {
            if (mes.action === "show-error") {
              this.errors = [...this.errors, extractErrorDetails(mes)];
            }
            break;
          }
          case "done": {
            this.status = "done";
            break;
          }
          case "state": {
            this.bundlerState = mes.state;
            break;
          }
        }
      },
    );

    if (options.experimental_enableServiceWorker) {
      this.serviceWorkerHandshake();
    }
  }

  private createBundlerURL() {
    let bundlerURL = this.options.bundlerURL || BUNDLER_URL;

    // if it's a custom, skip the rest
    if (this.options.bundlerURL) {
      return bundlerURL;
    }

    if (this.options.teamId) {
      bundlerURL =
        bundlerURL.replace(
          "https://",
          "https://" + this.options.teamId + "-",
        ) + `?cache=${Date.now()}`;
    }

    if (this.options.experimental_enableServiceWorker) {
      const suffixes: string[] = [];
      suffixes.push(Math.random().toString(36).slice(4));

      bundlerURL = bundlerURL.replace(
        SUFFIX_PLACEHOLDER,
        `-${
          this.options.experimental_stableServiceWorkerId ??
          suffixes.join("-")
        }`,
      );
    } else {
      bundlerURL = bundlerURL.replace(SUFFIX_PLACEHOLDER, "");
    }

    return bundlerURL;
  }

  /**
   * Creates (or recreates) the parent-owned Babel transpiler worker and returns
   * the `MessagePort` to transfer into the iframe. The iframe can no longer run
   * its own worker — without `allow-same-origin` it has an opaque origin, and a
   * same-origin worker script won't load there — so transpilation happens in
   * this worker on the parent's real origin. Per-transform traffic then flows
   * iframe<->worker directly over the entangled ports; the parent doesn't relay.
   */
  private createBabelWorkerPort(): MessagePort | undefined {
    const workerURL = this.options.babelWorkerURL;
    if (!workerURL) {
      console.warn(
        "[SandpackRuntime] No `babelWorkerURL` configured — the bundler cannot transpile without a Babel worker.",
      );
      return undefined;
    }

    let worker = this.babelWorker;
    if (!worker) {
      // The warm worker could not be created or has failed since: try once more.
      try {
        worker = this.babelWorker = this.spawnBabelWorker(workerURL);
      } catch (error) {
        this.reportBabelWorkerFailure(
          workerURL,
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    }
    this.connectedBabelWorker = worker;

    const channel = new MessageChannel();
    // Hand the worker one end; it binds its message bus to this port on receipt.
    worker.postMessage({ type: "connect" }, [channel.port1]);
    return channel.port2;
  }

  private spawnBabelWorker(workerURL: string): Worker {
    // Classic (not module) worker: the bundled worker lazily loads its Babel
    // plugin/preset chunks via importScripts(), which a `{ type: "module" }`
    // worker forbids. The worker artifact is built with outputFormat "global"
    // to match (see sandpack-bundler's babelWorker Parcel target).
    const worker = new Worker(workerURL);
    // A script that failed to load and an uncaught error show up only here, on
    // the Worker: the port the iframe holds stays silent, and every transform
    // would wait out its own timeout.
    worker.onerror = (event) =>
      this.onBabelWorkerFailure(worker, workerURL, describeWorkerError(event));
    worker.onmessageerror = () =>
      this.onBabelWorkerFailure(
        worker,
        workerURL,
        "a message from the worker could not be deserialized",
      );
    return worker;
  }

  private onBabelWorkerFailure(
    worker: Worker,
    workerURL: string,
    reason: string,
  ): void {
    // A worker a later navigation has replaced is already terminated.
    if (this.destroyed || this.babelWorker !== worker) return;
    if (this.connectedBabelWorker !== worker) {
      // Still warming, so nothing waits on it: registration spawns another one,
      // and a failure of that one is reported.
      worker.terminate();
      this.babelWorker = null;
      return;
    }
    // One report per worker. It is not terminated: after an uncaught error it
    // may still answer, and the next navigation replaces it either way.
    worker.onerror = null;
    worker.onmessageerror = null;
    this.reportBabelWorkerFailure(workerURL, reason);
  }

  private reportBabelWorkerFailure(workerURL: string, reason: string): void {
    // The bundler cannot see the worker behind its port. One that does not know
    // this message ignores it.
    this.iframeProtocol.dispatch({
      type: "babel-worker-error",
      url: workerURL,
      message: reason,
    });
    this.emitBuildFailure("Babel worker failed", `${workerURL}: ${reason}`);
  }

  /**
   * Tells this client's listeners about a failure the bundler cannot report,
   * as the messages of a failed build, which every host already handles.
   */
  private emitBuildFailure(title: string, message: string): void {
    const envelope = { $id: this.iframeProtocol.channelId, codesandbox: true };
    const messages: SandpackRuntimeMessage[] = [
      {
        ...envelope,
        type: "action",
        action: "show-error",
        title,
        message,
        path: "",
        line: 0,
        column: 0,
        payload: {},
      },
      { ...envelope, type: "done", compilatonError: true },
    ];
    for (const failure of messages) {
      Object.values(this.iframeProtocol.channelListeners).forEach((listener) =>
        listener(failure),
      );
    }
  }

  private serviceWorkerHandshake() {
    const channel = new MessageChannel();

    const iframeContentWindow = this.iframe.contentWindow;
    if (!iframeContentWindow) {
      throw new Error("Could not get iframe contentWindow");
    }

    const port = channel.port1;
    port.onmessage = (evt: MessageEvent) => {
      if (
        typeof evt.data === "object" &&
        evt.data.$channel === CHANNEL_NAME
      ) {
        switch (evt.data.$type) {
          case "preview/ready":
            // no op for now
            break;
          case "preview/request":
            this.handleWorkerRequest(evt.data, port);

            break;
        }
      }
    };

    const sendMessage = () => {
      const initMsg = {
        $channel: CHANNEL_NAME,
        $type: "preview/init",
      };

      iframeContentWindow.postMessage(initMsg, "*", [channel.port2]);

      this.iframe.removeEventListener("load", sendMessage);
    };

    this.iframe.addEventListener("load", sendMessage);
  }

  private async handleWorkerRequest(
    request: IPreviewRequestMessage,
    port: MessagePort,
  ) {
    const notFound = () => {
      const responseMessage: IPreviewResponseMessage = {
        $channel: CHANNEL_NAME,
        $type: "preview/response",
        id: request.id,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
        },
        status: 404,
        body: "File not found",
      };

      port.postMessage(responseMessage);
    };
    try {
      const filepath = new URL(request.url, this.bundlerURL).pathname;

      const headers: Record<string, string> = {};

      let body: string | undefined;
      if (await this.sandboxSetup.fs.exists(filepath)) {
        body = await this.sandboxSetup.fs.readFile(filepath);
      } else {
        const modulesFromManager = await this.getTranspiledFiles();
        const match = modulesFromManager.find((item) =>
          item.path.endsWith(filepath),
        );
        if (match) {
          body = match.code;
        }
      }

      if (body === undefined) {
        notFound();
        return;
      }

      if (!headers["Content-Type"]) {
        const extension = getExtension(filepath);
        const foundMimetype = EXTENSIONS_MAP.get(extension);
        if (foundMimetype) {
          headers["Content-Type"] = foundMimetype;
        }
      }

      const responseMessage: IPreviewResponseMessage = {
        $channel: CHANNEL_NAME,
        $type: "preview/response",
        id: request.id,
        headers,
        status: 200,
        body,
      };

      port.postMessage(responseMessage);
    } catch (err) {
      console.error(err);
      notFound();
    }
  }

  public setLocationURLIntoIFrame(): void {
    if (this.destroyed) return;
    this.initializationVersion++;
    this.fileResolverProtocol?.dispose();
    this.immutableFetchProtocol?.dispose();
    this.babelWorker?.terminate();
    this.babelWorker = null;
    this.connectedBabelWorker = null;
    // Download and initialize the compiler alongside the iframe bootstrap.
    // Only an authorized register-frame handshake receives its MessagePort;
    // warming the parent-owned worker grants the document no capabilities.
    this.invalidateBootSnapshot();
    if (this.options.babelWorkerURL) {
      try {
        this.babelWorker = this.spawnBabelWorker(this.options.babelWorkerURL);
        this.prewarmBabelWorker(this.babelWorker);
      } catch {
        // Registration retries and reports the normal worker creation error.
      }
    }
    const urlSource = this.options.startRoute
      ? new URL(this.options.startRoute, this.bundlerURL).toString()
      : this.bundlerURL;

    // Arm one expected `initialized` (R3-353): this navigation is host-initiated,
    // so the boot that follows it is legitimate. Every legitimate (re)boot in the
    // system passes through here — the constructor and the `refresh` dispatch —
    // which is exactly what makes "nothing armed" mean "not ours".
    const nonce = this.initGuard.arm();
    // The page echoes its navigation's nonce, so a page of an overtaken
    // navigation cannot spend the credit of the one that replaces it.
    const url = new URL(urlSource, document.baseURI);
    url.searchParams.set(BOOT_NONCE_PARAM, nonce);
    // One navigation per armed boot. Calling location.replace as well can
    // schedule a second load and also throws for a cross-origin document.
    this.iframe.src = url.toString();
    this.armBootDeadline(nonce, urlSource);
  }

  /**
   * Bounds the wait for the page of the navigation just started. A page that
   * never loads (offline, a 404 after a deploy) posts nothing, and its armed
   * boot would keep every later reload request ignored.
   */
  private armBootDeadline(nonce: string, pageURL: string): void {
    this.clearBootDeadline();
    const timeoutMs = this.options.bootTimeoutMs ?? BOOT_TIMEOUT_MS;
    if (!(timeoutMs > 0) || !Number.isFinite(timeoutMs)) return;
    this.bootDeadline = setTimeout(() => {
      this.bootDeadline = null;
      if (this.destroyed || !this.initGuard.expire(nonce)) return;
      this.emitBuildFailure(
        "Preview page failed to load",
        `${pageURL} did not start within ${timeoutMs} ms of being opened.`,
      );
    }, timeoutMs);
  }

  private clearBootDeadline(): void {
    if (this.bootDeadline !== null) clearTimeout(this.bootDeadline);
    this.bootDeadline = null;
  }

  /**
   * Spend one armed `initialized`, or refuse this boot (R3-353).
   *
   * Refusing is terminal for this client: the frame is blanked so the rogue
   * document — which still holds whatever it scraped before navigating — stops
   * executing, the client detaches, and the host is told through
   * `onUnexpectedNavigation` so it can surface or re-create the frame. Nothing is
   * connected and nothing is registered, so no fs port is ever minted for it.
   */
  private consumeExpectedInitialization(nonce?: unknown): boolean {
    const decision = this.initGuard.decide(nonce);
    if (decision === "accept") {
      if (this.initGuard.pending === 0) this.clearBootDeadline();
      return true;
    }
    // A page of a navigation this frame has since overtaken: the newer one
    // replaces it, and nothing is connected or registered for it meanwhile.
    if (decision === "stale") return false;
    if (this.refusedBoot) return false; // already torn down; stay quiet
    this.refusedBoot = true;
    console.error(
      "[Sandpack] Refusing to register a frame that booted from a navigation " +
        "this client did not perform (R3-353). The frame is being torn down.",
    );
    try {
      this.iframe.src = "about:blank";
    } catch {
      /* the element may already be gone */
    }
    this.destroy();
    this.options.onUnexpectedNavigation?.();
    return false;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.initializationVersion++;
    this.unsubscribeChannelListener();
    this.unsubscribeGlobalListener();
    this.unsubscribeFsWatcher?.();
    this.clearBootDeadline();
    this.fileResolverProtocol?.dispose();
    this.immutableFetchProtocol?.dispose();
    this.babelWorker?.terminate();
    this.iframeProtocol.cleanup();
  }

  updateOptions(options: ClientOptions): void {
    if (!deepEqual(this.options, options)) {
      this.options = options;
      this.updateSandbox();
    }
  }

  private invalidateBootSnapshot(): void {
    this.fsMutationGen++;
    this.bootSnapshotPromise = null;
  }

  private subscribeToFsChanges(): void {
    this.unsubscribeFsWatcher?.();
    this.unsubscribeFsWatcher = this.fs.onChange?.(() => {
      this.invalidateBootSnapshot();
    });
  }

  /**
   * Updates the local sandbox state. The bundler watches the shared filesystem
   * itself, so there is nothing to push to the iframe here — a file mutation
   * triggers a rebuild on the bundler side without a `compile` message. A
   * template/environment change is handled by re-registering the client (see
   * `useClient`'s `watchFileChanges` effect), which re-runs `computeInitConfig`.
   */
  updateSandbox(sandboxSetup = this.sandboxSetup): void {
    const prevFs = this.sandboxSetup.fs;
    this.sandboxSetup = {
      ...this.sandboxSetup,
      ...sandboxSetup,
    };
    this.fs = this.sandboxSetup.fs;
    if (this.fs !== prevFs) {
      this.subscribeToFsChanges();
    }
    this.invalidateBootSnapshot();
  }

  /**
   * Computes the bundler's bootstrap config. Delivered once via the
   * `register-frame` handshake (see the `initialized` handler) instead of a
   * `compile` message, since the bundler now self-watches the filesystem.
   */
  private async collectBootSnapshot(): Promise<{
    fileNames: string[];
    fsSnapshot: FsSnapshot;
  }> {
    const MAX_SNAPSHOT_BYTES = 512 * 1024;
    const MAX_TOTAL_SNAPSHOT_BYTES = 8 * 1024 * 1024;
    const TEXT_EXT_RE = /\.(?:[cm]?[jt]sx?|css|json|html?|mdx?|svg)$/i;

    for (;;) {
      if (!this.bootSnapshotPromise) {
        const fs = this.sandboxSetup.fs;
        const gen = this.fsMutationGen;
        const promise = (async () => {
          const fileNames = await fs.list();
          const entries = await Promise.all(
            fileNames.map(async (rawPath) => {
              const norm = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
              if (norm.startsWith("/node_modules/") || !TEXT_EXT_RE.test(norm)) {
                return null;
              }
              try {
                const content = await fs.readFile(rawPath);
                if (
                  typeof content === "string" &&
                  content.length <= MAX_SNAPSHOT_BYTES
                ) {
                  return { path: `/app${norm}`, content };
                }
              } catch {
                // Binary or unreadable entry — leave to lazy Port read.
              }
              return null;
            }),
          );
          const fsSnapshot: FsSnapshot = [];
          let totalBytes = 0;
          for (const entry of entries) {
            if (!entry) continue;
            if (totalBytes + entry.content.length > MAX_TOTAL_SNAPSHOT_BYTES) {
              continue;
            }
            totalBytes += entry.content.length;
            fsSnapshot.push(entry);
          }
          return { gen, fileNames, fsSnapshot };
        })();
        this.bootSnapshotPromise = promise;
        promise.catch(() => {
          if (this.bootSnapshotPromise === promise) {
            this.bootSnapshotPromise = null;
          }
        });
      }

      const result = await this.bootSnapshotPromise;
      if (result.gen === this.fsMutationGen || this.destroyed) {
        return { fileNames: result.fileNames, fsSnapshot: result.fsSnapshot };
      }
      // A filesystem mutation occurred while the snapshot was in flight;
      // retry now that bootSnapshotPromise has been invalidated.
    }
  }

  private prewarmBabelWorker(worker: Worker): void {
    const tmpl = this.sandboxSetup.template;
    if (tmpl && !/react/i.test(tmpl)) {
      return;
    }
    const REFRESH_RE = /^(?!\/node_modules\/).*\.((m|c)?jsx?|tsx)$/i;
    const COVERED_RE = /\.(m|c)?(t|j)sx?$/;
    const REACT_REFRESH_CONFIG = {
      presets: [["react", { runtime: "automatic" }]],
      plugins: [["react-refresh/babel", { skipEnvCheck: true }]],
    };
    const PLAIN_CONFIG = {
      presets: [["react", { runtime: "automatic" }]],
    };
    const snapshotPromise =
      this.options.fsSnapshot !== undefined
        ? Promise.resolve({ fsSnapshot: this.options.fsSnapshot })
        : this.collectBootSnapshot();
    void snapshotPromise
      .then(({ fsSnapshot }) => {
        if (this.destroyed || this.babelWorker !== worker) return;
        const files: Array<{ code: string; filepath: string; config: unknown }> = [];
        for (const entry of fsSnapshot) {
          if (typeof entry.content !== "string") continue;
          if (entry.content.startsWith("/* @sandpack-raw-cjs */")) continue;
          const fp = entry.path;
          if (REFRESH_RE.test(fp)) {
            files.push({ code: entry.content, filepath: fp, config: REACT_REFRESH_CONFIG });
          } else if (COVERED_RE.test(fp) && !fp.endsWith(".d.ts")) {
            files.push({ code: entry.content, filepath: fp, config: PLAIN_CONFIG });
          }
        }
        if (files.length > 0) {
          worker.postMessage({ type: "prewarm", id: this.initializationVersion, files });
        }
      })
      .catch(() => undefined);
  }

  private async computeInitConfig(): Promise<{
    hostControlledRefresh: boolean;
    template?: string;
    logLevel: SandpackLogLevel;
    sandpackCdnRoot?: string;
    sdkIntegrity?: SdkIntegrity;
    dirtyPaths?: string[];
    distrustArtifacts?: boolean;
    fsSnapshot?: FsSnapshot;
    appPaths?: string[];
    region?: string;
    packageJSON?: Record<string, unknown>;
  }> {
    const fs = this.sandboxSetup.fs;

    // BOOT_SCAFFOLDING_SPEC §3 — the resolved package.json is delivered to the
    // bundler OUT-OF-BAND in this config (`packageJSON` below), so we no longer
    // write a synthesized copy into the shared filesystem. (The old
    // `addPackageJSONIfNeeded(fs, …)` write is what put `package.json` into the
    // CoW writable layer and forced the rewrite-loop guard.)
    //
    // Prefer the repo's FS package.json when present, but always merge the
    // handshake `dependencies`/`devDependencies` on top — hosts inject
    // platform-only packages (e.g. html-to-image for a preview bus) via setup
    // without rewriting the user-facing manifest that landed in the FS.
    const setupPackageJSON = JSON.parse(
      createPackageJSON(
        this.sandboxSetup.dependencies,
        this.sandboxSetup.devDependencies,
        this.sandboxSetup.entry,
      ),
    ) as Record<string, unknown>;
    let packageJSON: Record<string, unknown> = setupPackageJSON;
    try {
      if (await fs.exists("/package.json")) {
        const fsPackageJSON = JSON.parse(
          await fs.readFile("/package.json"),
        ) as Record<string, unknown>;
        packageJSON = {
          ...setupPackageJSON,
          ...fsPackageJSON,
          dependencies: {
            ...((fsPackageJSON.dependencies as Record<string, string>) ??
              {}),
            ...((setupPackageJSON.dependencies as Record<
              string,
              string
            >) ?? {}),
          },
          devDependencies: {
            ...((fsPackageJSON.devDependencies as Record<
              string,
              string
            >) ?? {}),
            ...((setupPackageJSON.devDependencies as Record<
              string,
              string
            >) ?? {}),
          },
          // Prefer the handshake entry (devtools wrapper) when the host set one.
          main: setupPackageJSON.main ?? fsPackageJSON.main,
        };
      }
    } catch (e) {
      console.error(
        createError(
          "could not parse package.json file: " + (e as Error).message,
        ),
      );
    }

    // getTemplate only reads Object.keys(modules) to match on file paths, so
    // a file-name -> true map is all it needs. When caller supplies an explicit
    // `options.fsSnapshot`, skip reading every file's contents just to discard it.
    let fileNames: string[];
    let autoSnapshot: FsSnapshot | undefined;
    if (this.options.fsSnapshot !== undefined) {
      fileNames = await fs.list();
    } else {
      const collected = await this.collectBootSnapshot();
      fileNames = collected.fileNames;
      if (collected.fsSnapshot.length > 0) {
        autoSnapshot = collected.fsSnapshot;
      }
    }
    const fileNameMap = Object.fromEntries(
      fileNames.map((p) => [p, true] as const),
    );
    const appPaths = fileNames.map(
      (p) => `/app${p.startsWith("/") ? p : `/${p}`}`,
    );

    return {
      hostControlledRefresh: true,
      template:
        this.sandboxSetup.template ||
        getTemplate(packageJSON, fileNameMap),
      logLevel: this.options.logLevel ?? SandpackLogLevel.Info,
      // Self-hosted sandpack-cdn root — bundler must not use any public CDN.
      sandpackCdnRoot: this.options.sandpackCdnRoot,
      // Host-pinned SDK integrity hashes (SDK_PACKAGING_SPEC §5.2), forwarded
      // verbatim into register-frame for the bundler to verify against. The host
      // sets it via client options; absent → the bundler skips verification.
      sdkIntegrity: this.options.sdkIntegrity,
      // The §5.2 dirty set, forwarded verbatim into register-frame so the bundler
      // skips seeding artifacts for paths edited in a previous session. Absent ⇒
      // nothing dirty.
      dirtyPaths: this.options.dirtyPaths,
      // The §5.7 per-commit distrust mark, forwarded verbatim into register-frame so
      // the bundler ignores the zip's artifact section when a prior session caught a
      // tampered artifact for this commit. Absent/false ⇒ artifacts trusted.
      distrustArtifacts: this.options.distrustArtifacts,
      // R3-49b batch-hydration snapshot, forwarded verbatim into register-frame so
      // the bundler hydrates its read caches before the first compile. Defaults to
      // the host's auto-collected text snapshot when caller omits an explicit one.
      fsSnapshot: this.options.fsSnapshot ?? autoSnapshot,
      // Complete `/app` path listing for local negative `isFileAsync` lookups.
      appPaths: appPaths.length > 0 ? appPaths : undefined,
      // The chrome region this frame occupies (R3-114), forwarded verbatim into
      // register-frame so the bundler surfaces it on the runtime global for the
      // SDK's getRegion(). Absent ⇒ the app reads no region.
      region: this.options.region,
      // BOOT_SCAFFOLDING_SPEC §3 — the resolved root package.json, forwarded
      // out-of-band so the bundler reads it from config instead of the FS and no
      // synthesized `package.json` is written into the CoW writable layer. This
      // is the same object `getTemplate` consumes above (the repo's file when
      // present, else the setup-derived default).
      packageJSON,
    };
  }

  /**
   * Relays the set of changed file paths to the bundler so it can re-bundle.
   * The bundler can't observe parent-side writes to the shared filesystem on
   * its own: zenfs's `Port` backend doesn't forward watch events across the
   * iframe boundary. This lightweight signal replaces the old per-change
   * `compile` message — it carries only paths, not template/options/config.
   */
  public notifyFilesChanged(paths: string[]): void {
    if (!paths.length) {
      return;
    }
    this.invalidateBootSnapshot();
    this.dispatch({ type: "fs-change", paths });
  }

  public dispatch(message: SandpackRuntimeMessage): void {
    if (this.destroyed) return;
    /**
     * Intercept "refresh" dispatch: this will make sure
     * that the iframe is still in the location it's supposed to be.
     * External links inside the iframe will change the location and
     * prevent the user from navigating back.
     */
    if (message.type === "refresh") {
      this.setLocationURLIntoIFrame();

      if (this.options.experimental_enableServiceWorker) {
        this.serviceWorkerHandshake();
      }
      return;
    }

    this.iframeProtocol.dispatch(message);
  }

  public listen(listener: ListenerFunction): UnsubscribeFunction {
    return this.iframeProtocol.channelListen(listener);
  }

  /**
   * Get the URL of the contents of the current sandbox.
   *
   * R3-367 — GESTURE-GATED. This POSTs the ENTIRE app filesystem to
   * codesandbox.io from the parent page; the fs may contain the user's data
   * (spaces, mounts), so the export is reachable only when the user has been
   * active on the page (`navigator.userActivation.hasBeenActive` — the sticky
   * flag, because the fs snapshot can outlive a transient-activation window).
   * Without any user activation this refuses BEFORE reading the filesystem:
   * nothing is posted, and a `sandpack-security-violation` CustomEvent is
   * dispatched on the window for the host to journal (site-main wires the
   * listener into its security-events seam).
   */
  public async getCodeSandboxURL(): Promise<{
    sandboxId: string;
    editorUrl: string;
    embedUrl: string;
  }> {
    if (!codeSandboxExportAllowed()) {
      // No user has ever interacted with this page: an export initiated here
      // would be app- or script-initiated, not user-initiated. Refuse and make
      // the refusal observable — BEFORE reading the filesystem.
      notifyCodeSandboxExportRefused();
      throw new Error(
        "getCodeSandboxURL requires user activation (R3-367 gesture gate)",
      );
    }

    const snapshot = await snapshotFS(this.sandboxSetup.fs);

    const paramFiles = Object.keys(snapshot).reduce(
      (prev, next) => ({
        ...prev,
        [next.replace("/", "")]: {
          content: snapshot[next],
          isBinary: false,
        },
      }),
      {},
    );

    const res = await fetch(
      "https://codesandbox.io/api/v1/sandboxes/define?json=1",
      {
        method: "POST",
        body: JSON.stringify({ files: paramFiles }),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
      },
    );

    const { sandbox_id: sandboxId } = (await res.json()) as {
      sandbox_id: string;
    };
    return {
      sandboxId,
      editorUrl: `https://codesandbox.io/s/${sandboxId}`,
      embedUrl: `https://codesandbox.io/embed/${sandboxId}`,
    };
  }

  public getTranspilerContext = (): Promise<
    Record<string, Record<string, unknown>>
  > =>
    new Promise((resolve) => {
      const unsubscribe = this.listen((message) => {
        if (message.type === "transpiler-context") {
          resolve(message.data);

          unsubscribe();
        }
      });

      this.dispatch({ type: "get-transpiler-context" });
    });

  public getTranspiledFiles = (): Promise<
    Array<{ path: string; code: string }>
  > => {
    return new Promise((resolve) => {
      const unsubscribe = this.listen((message) => {
        if (message.type === "all-modules") {
          resolve(message.data);

          unsubscribe();
        }
      });

      this.dispatch({ type: "get-modules" });
    });
  };

  private initializeElement(): void {
    this.iframe.style.border = "0";
    this.iframe.style.width = this.options.width || "100%";
    this.iframe.style.height = this.options.height || "100%";
    this.iframe.style.overflow = "hidden";

    nullthrows(
      this.element.parentNode,
      "The given iframe does not have a parent.",
    );

    this.element.parentNode!.replaceChild(this.iframe, this.element);
  }
}

/**
 * Read every tracked file from the filesystem into a plain `{ path: code }`
 * snapshot. Used wherever the bundler protocol still expects a flat module
 * map (the iframe `compile` payload, Open-in-CodeSandbox, etc.).
 */
async function snapshotFS(
  fs: SandpackFS,
): Promise<Record<string, string>> {
  const paths = await fs.list();
  const out: Record<string, string> = {};
  await Promise.all(
    paths.map(async (path) => {
      out[path] = await fs.readFile(path);
    }),
  );
  return out;
}
