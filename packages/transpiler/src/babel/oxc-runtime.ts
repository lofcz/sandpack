// Node / CLI runtime loader for the single-threaded Oxc WASM transpiler.
// Loads `wasm/oxc_transpiler_bg.wasm` from the package once so the CLI and Node
// tests run the exact same compiler bytes as the browser worker.
import { __wbg_reset, initSync, transform_source } from '../../wasm/oxc_transpiler.js';

export interface OxcTransformResult {
  code: string;
  dependencies: string[];
  errors: string[];
}

let initPromise: Promise<void> | null = null;
let compiledModule: WebAssembly.Module | null = null;

// Dynamic specifier helper so bundlers targeting non-Node runtimes do not try
// to statically resolve `node:*` built-ins and `tsconfig.json` stays free of `@types/node`.
const dynamicImport = (specifier: string): Promise<any> =>
  new Function('s', 'return import(s)')(specifier);

async function loadNodeWasm(): Promise<void> {
  const [fs, path, url] = await Promise.all([
    dynamicImport('node:fs'),
    dynamicImport('node:path'),
    dynamicImport('node:url'),
  ]);
  const baseDir: string = path.dirname(url.fileURLToPath(import.meta.url));
  const candidates = [
    path.join(baseDir, '..', 'wasm', 'oxc_transpiler_bg.wasm'),
    path.join(baseDir, '..', '..', 'wasm', 'oxc_transpiler_bg.wasm'),
    path.join(baseDir, '..', 'worker', 'oxc-transpiler.wasm'),
    path.join(baseDir, '..', '..', 'worker', 'oxc-transpiler.wasm'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const bytes: Uint8Array<ArrayBuffer> = fs.readFileSync(candidate);
      const module = new WebAssembly.Module(bytes);
      compiledModule = module;
      initSync({ module });
      return;
    }
  }
  throw new Error(`Cannot locate oxc_transpiler_bg.wasm (searched from ${baseDir})`);
}

export function ensureOxc(): Promise<void> {
  if (!initPromise) {
    initPromise = loadNodeWasm().catch((err) => {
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
    // Any exception thrown out of `transform_source` (e.g. WebAssembly.RuntimeError
    // or RangeError stack overflow) means the WASM instance trapped or aborted.
    // Re-instantiate synchronously from the cached WebAssembly.Module (~0.2 ms)
    // so subsequent transforms stay healthy.
    recoverWasmInstance();
    throw err;
  }
}
