// Node / CLI runtime loader for the single-threaded Oxc WASM transpiler.
// Loads `wasm/oxc_transpiler_bg.wasm` from the package once so the CLI and Node
// tests run the exact same compiler bytes as the browser worker.
import { initSync, transform_source } from '../../wasm/oxc_transpiler.js';

declare const __dirname: string | undefined;

let initPromise: Promise<void> | null = null;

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
      const bytes: Uint8Array = fs.readFileSync(candidate);
      initSync({ module: bytes });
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

export async function runOxcTransform(
  filename: string,
  code: string,
  optionsJson: string,
): Promise<string> {
  await ensureOxc();
  return transform_source(filename, code, optionsJson);
}
