// Same-origin transform worker backed by our single-threaded Oxc WASM binary
// (`worker/oxc-transpiler.wasm`), with lazy-loaded MDX compilation
// (`worker/mdx-worker-chunk.js`) so non-MDX React/worksheet previews never pay
// MDX's ~650 KB parse/download cost.
//
// Also accepts direct `{ type: 'prewarm', files }` messages from the host page
// while the preview iframe is booting, compiling workspace files into the
// worker's in-memory + IndexedDB cache before the bundler even asks for them.
import { bindWorkerMessageBus } from '@immediately-run/worker-transport';
import { ensureOxc, transformBabel, type ITransformData } from '../src/babel/transform';
import { cachedTransform } from '../src/babel/transform-cache';

type MdxCompiler = (code: string, path: string) => Promise<string>;
declare const importScripts: (...urls: string[]) => void;

// Start fetching + compiling `oxc-transpiler.wasm` immediately on worker boot
// so it finishes in parallel with iframe initialization.
void ensureOxc().catch(() => undefined);

let mdxCompiler: MdxCompiler | null = null;
function loadMdxCompiler(): MdxCompiler {
  if (mdxCompiler) return mdxCompiler;
  const href = typeof self !== 'undefined' && self.location?.href
    ? self.location.href
    : 'https://worker.local/babel-worker.js';
  const base = new URL(href);
  const chunkUrl = new URL('mdx-worker-chunk.js', base);
  if (base.search) chunkUrl.search = base.search;
  importScripts(chunkUrl.href);
  const loaded = (self as unknown as { __irCompileMdx?: MdxCompiler }).__irCompileMdx;
  if (typeof loaded !== 'function') {
    throw new Error('Failed to initialize MDX worker chunk');
  }
  mdxCompiler = loaded;
  return loaded;
}

// Track in-flight transforms by (filepath + config + source) so a prewarmed
// compile and a live bundler request share the exact same Promise.
const inFlight = new Map<string, Promise<unknown>>();
function runTransform(data: ITransformData) {
  const sig = `${data.filepath}\0${JSON.stringify(data.config ?? null)}\0${data.code}`;
  const existing = inFlight.get(sig);
  if (existing) return existing;
  const promise = cachedTransform(data, transformBabel).finally(() => {
    inFlight.delete(sig);
  });
  inFlight.set(sig, promise);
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
    await ensureOxc();
    const specifiers = new Set<string>();
    for (const item of files) {
      try {
        const res = (await runTransform(item)) as { dependencies?: Set<string> };
        if (res?.dependencies) {
          for (const dep of res.dependencies) specifiers.add(dep);
        }
      } catch {
        // Individual syntax errors will be surfaced cleanly when the bundler requests that file.
      }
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
      case 'transform':
        return runTransform(data as ITransformData);
      case 'mdx-compile': {
        const { code, path } = data as { code: string; path: string };
        return loadMdxCompiler()(code, path);
      }
      default:
        return Promise.reject(new Error('Unknown method'));
    }
  },
});
