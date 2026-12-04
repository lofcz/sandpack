// Classic Web Worker runtime loader for the single-threaded Oxc WASM transpiler.
// Aliased over `./oxc-runtime` in `rslib.config.ts` for the `worker` IIFE build so
// the worker bundle has zero Node built-ins and fetches `oxc-transpiler.wasm`
// directly beside `babel-worker.js` (preserving any `?v=` cache-busting query).
import init, { transform_source } from '../../wasm/oxc_transpiler.js';

let initPromise: Promise<void> | null = null;

function resolveWorkerWasmUrl(): string {
  const href = typeof self !== 'undefined' && self.location?.href
    ? self.location.href
    : 'https://worker.local/babel-worker.js';
  const base = new URL(href);
  const wasmUrl = new URL('oxc-transpiler.wasm', base);
  if (base.search) wasmUrl.search = base.search;
  return wasmUrl.href;
}

async function loadWasm(): Promise<void> {
  const url = resolveWorkerWasmUrl();
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch Oxc WASM (${response.status}): ${url}`);
  }
  // Prefer streaming compilation when the server sends `application/wasm`;
  // fall back to ArrayBuffer compilation (e.g., Node vm harness or blob shims).
  const contentType = response.headers?.get?.('content-type') ?? '';
  if (
    typeof WebAssembly.compileStreaming === 'function' &&
    contentType.includes('application/wasm')
  ) {
    try {
      const module = await WebAssembly.compileStreaming(response.clone());
      await init({ module_or_path: module });
      return;
    } catch {
      // Fall through to arrayBuffer path below.
    }
  }
  const bytes = await response.arrayBuffer();
  const module = await WebAssembly.compile(bytes);
  await init({ module_or_path: module });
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

export async function runOxcTransform(
  filename: string,
  code: string,
  optionsJson: string,
): Promise<string> {
  await ensureOxc();
  return transform_source(filename, code, optionsJson);
}
