// Same-origin transform worker backed by our single-threaded Oxc WASM binary
// (`worker/oxc-transpiler.wasm`), with lazy-loaded MDX compilation
// (`worker/mdx-worker-chunk.js`) so non-MDX React/worksheet previews never pay
// MDX's ~650 KB parse/download cost.
//
// Also accepts direct `{ type: 'prewarm', files }` messages from the host page
// while the preview iframe is booting, compiling workspace files into the
// worker's in-memory + IndexedDB cache before the bundler even asks for them.
import { bindWorkerMessageBus } from '@immediately-run/worker-transport';
import {
  ensureOxc,
  transformBabel,
  type BabelTransformResult,
  type ITransformData,
} from '../src/babel/transform';
import { getSharedTransformStore, transformKey } from '../src/babel/transform-cache';

type MdxCompiler = (code: string, path: string) => Promise<string>;
declare const importScripts: (...urls: string[]) => void;

// Start opening IndexedDB AND fetching/compiling `oxc-transpiler.wasm`
// immediately on worker boot so both finish in parallel with iframe init.
const store = getSharedTransformStore();
store.warm?.();
void ensureOxc().catch(() => undefined);

function resolveSiblingWorkerUrl(filename: string): string {
  const href = typeof self !== 'undefined' && self.location?.href
    ? self.location.href
    : 'https://worker.local/babel-worker.js';
  try {
    const base = new URL(href);
    if (base.protocol === 'blob:') {
      const inner = base.pathname;
      if (inner && /^https?:\/\//i.test(inner)) {
        return new URL(`/${filename}`, new URL(inner).origin).href;
      }
      return `/${filename}`;
    }
    const url = new URL(filename, base);
    if (base.search) url.search = base.search;
    return url.href;
  } catch {
    return `/${filename}`;
  }
}

let mdxCompiler: MdxCompiler | null = null;
function loadMdxCompiler(): MdxCompiler {
  if (mdxCompiler) return mdxCompiler;
  importScripts(resolveSiblingWorkerUrl('mdx-worker-chunk.js'));
  const loaded = (self as unknown as { __irCompileMdx?: MdxCompiler }).__irCompileMdx;
  if (typeof loaded !== 'function') {
    throw new Error('Failed to initialize MDX worker chunk');
  }
  mdxCompiler = loaded;
  return loaded;
}

// Track urgent bundler requests so background prewarm yields immediately and
// never starves live transforms.
let urgentPending = 0;
const urgentWaiters: Array<() => void> = [];
function waitForIdle(): Promise<void> {
  if (urgentPending === 0) return Promise.resolve();
  return new Promise((resolve) => {
    urgentWaiters.push(resolve);
  });
}
function finishUrgent(): void {
  urgentPending = Math.max(0, urgentPending - 1);
  if (urgentPending === 0 && urgentWaiters.length > 0) {
    const waiters = urgentWaiters.splice(0);
    for (const wake of waiters) wake();
  }
}

// Track in-flight transforms by cache-key digest (not full source text) so a
// prewarmed compile and a live bundler request share the exact same Promise
// without retaining large source strings or double-serializing configs.
const inFlight = new Map<string, Promise<BabelTransformResult>>();
async function runTransform(
  data: ITransformData,
  precomputedKey?: string,
): Promise<BabelTransformResult> {
  if (typeof data?.code !== 'string') {
    return transformBabel(data);
  }
  const key = precomputedKey ?? (await transformKey(data));
  const existing = inFlight.get(key);
  if (existing) return existing;

  const promise = (async (): Promise<BabelTransformResult> => {
    try {
      const kept = await store.get(key);
      if (kept && typeof kept.code === 'string') return kept;
    } catch {
      // Cache read failure falls through to compiler.
    }
    const result = await transformBabel(data);
    void store.set(key, result).catch(() => undefined);
    return result;
  })().finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

// Host-side prewarm message (before or alongside the `{ type: 'connect' }` handshake).
// Replies with `{ type: 'prewarm-done', id, specifiers }` listing discovered import
// specifiers so the host/bundler can overlap package resolution if desired.
self.addEventListener('message', (evt: MessageEvent) => {
  const msg = evt.data;
  if (!msg || typeof msg !== 'object' || msg.type !== 'prewarm' || !Array.isArray(msg.files)) {
    return;
  }
  const files = msg.files as ITransformData[];
  void (async () => {
    const specifiers = new Set<string>();

    // 1. Compute cache keys once and run a single batched `getMany()` lookup
    //    BEFORE `await ensureOxc()`, so warm prewarms resolve in ~5 ms without
    //    waiting for WASM download/compile.
    const keyed = await Promise.all(
      files.map(async (item) => ({
        item,
        key: typeof item?.code === 'string' ? await transformKey(item) : null,
      })),
    );

    const lookupKeys: string[] = [];
    const lookupIndices: number[] = [];
    for (let i = 0; i < keyed.length; i++) {
      const k = keyed[i]!.key;
      if (k !== null) {
        lookupKeys.push(k);
        lookupIndices.push(i);
      }
    }

    const hitIndices = new Set<number>();
    if (lookupKeys.length > 0) {
      try {
        const found = store.getMany
          ? await store.getMany(lookupKeys)
          : await Promise.all(lookupKeys.map((k) => store.get(k)));
        for (let j = 0; j < found.length; j++) {
          const entry = found[j];
          if (entry && typeof entry.code === 'string') {
            hitIndices.add(lookupIndices[j]!);
            if (entry.dependencies) {
              for (const dep of entry.dependencies) specifiers.add(dep);
            }
          }
        }
      } catch {
        // Non-fatal; missed items fall through to compilation.
      }
    }

    // 2. Only initialize WASM if there are actual cache misses.
    const misses = keyed.filter((_, idx) => !hitIndices.has(idx));
    if (misses.length > 0) {
      await ensureOxc();
      for (let i = 0; i < misses.length; i++) {
        if (urgentPending > 0) await waitForIdle();
        if (i > 0) {
          // Yield to the event loop between misses so urgent bundler requests
          // arriving during prewarm are never starved.
          await new Promise<void>((r) => setTimeout(r, 0));
          if (urgentPending > 0) await waitForIdle();
        }
        const { item, key } = misses[i]!;
        try {
          const res = key !== null ? await runTransform(item, key) : await transformBabel(item);
          if (res?.dependencies) {
            for (const dep of res.dependencies) specifiers.add(dep);
          }
        } catch {
          // Individual syntax errors will be surfaced cleanly when the bundler requests that file.
        }
      }
      // 3. Flush all staged cache writes in one coalesced IDB transaction.
      void store.flush?.().catch(() => undefined);
    }

    if (typeof (self as unknown as { postMessage?: Function }).postMessage === 'function') {
      (self as unknown as { postMessage: (m: unknown) => void }).postMessage({
        type: 'prewarm-done',
        id: msg.id,
        specifiers: [...specifiers],
      });
    }
  })().catch(() => undefined);
});

bindWorkerMessageBus(self, {
  channel: 'sandpack-babel',
  handleRequest: (method, data) => {
    switch (method) {
      case 'transform': {
        urgentPending += 1;
        return runTransform(data as ITransformData).finally(finishUrgent);
      }
      case 'mdx-compile': {
        const { code, path } = data as { code: string; path: string };
        return loadMdxCompiler()(code, path);
      }
      default:
        return Promise.reject(new Error('Unknown method'));
    }
  },
});
