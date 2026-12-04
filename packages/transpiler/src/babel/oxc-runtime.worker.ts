// Classic Web Worker runtime loader for the single-threaded Oxc WASM transpiler.
// Aliased over `./oxc-runtime` in `rslib.config.ts` for the `worker` IIFE build so
// the worker bundle has zero Node built-ins and fetches `oxc-transpiler.wasm`
// directly beside `babel-worker.js` (preserving any `?v=` cache-busting query).
import { __wbg_reset, initSync, transform_source } from '../../wasm/oxc_transpiler.js';
import type { OxcTransformResult } from './oxc-runtime';

export type { OxcTransformResult };

let initPromise: Promise<void> | null = null;
let compiledModule: WebAssembly.Module | null = null;

function resolveWorkerWasmUrl(): string {
  const href = typeof self !== 'undefined' && self.location?.href
    ? self.location.href
    : 'https://worker.local/babel-worker.js';
  try {
    const base = new URL(href);
    if (base.protocol === 'blob:') {
      // `new URL('oxc-transpiler.wasm', 'blob:https://...')` throws TypeError;
      // fall back to the embedded origin when available.
      const inner = base.pathname;
      if (inner && /^https?:\/\//i.test(inner)) {
        return new URL('/oxc-transpiler.wasm', new URL(inner).origin).href;
      }
      return '/oxc-transpiler.wasm';
    }
    const wasmUrl = new URL('oxc-transpiler.wasm', base);
    if (base.search) wasmUrl.search = base.search;
    return wasmUrl.href;
  } catch {
    return '/oxc-transpiler.wasm';
  }
}

async function loadWasm(): Promise<void> {
  const url = resolveWorkerWasmUrl();
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch Oxc WASM (${response.status}): ${url}`);
  }
  // Prefer streaming compilation without `response.clone()` (which double-buffers
  // the ~2 MB binary) when the server sends `application/wasm`.
  const contentType = response.headers?.get?.('content-type') ?? '';
  let module: WebAssembly.Module;
  if (
    typeof WebAssembly.compileStreaming === 'function' &&
    contentType.includes('application/wasm')
  ) {
    try {
      module = await WebAssembly.compileStreaming(response);
    } catch {
      const fallback = response.bodyUsed ? await fetch(url) : response;
      module = await WebAssembly.compile(await fallback.arrayBuffer());
    }
  } else {
    module = await WebAssembly.compile(await response.arrayBuffer());
  }
  compiledModule = module;
  initSync({ module });
}

export function ensureOxc(): Promise<void> {
  if (!initPromise) {
    initPromise = loadWasm().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

function recoverWasmInstance(): void {
  __wbg_reset();
  if (compiledModule) {
    initSync({ module: compiledModule });
  } else {
    initPromise = null;
  }
}

export async function runOxcTransform(
  filename: string,
  code: string,
  flags: number,
): Promise<OxcTransformResult> {
  await ensureOxc();
  try {
    const out = transform_source(filename, code, flags);
    try {
      return {
        code: out.take_code(),
        dependencies: out.take_dependencies(),
        errors: out.take_errors(),
      };
    } finally {
      out.free();
    }
  } catch (err) {
    // Re-instantiate synchronously from the cached WebAssembly.Module (~0.2 ms)
    // after any WASM trap / stack overflow so the worker stays healthy.
    recoverWasmInstance();
    throw err;
  }
}
