#!/usr/bin/env node
// Keeps `wasm/oxc_transpiler.js` classic-worker safe (no `import.meta.url`),
// injects `__wbg_reset()` for synchronous WASM trap/panic recovery, cleans up
// wasm-pack metadata files, and copies the compiled WASM binary into
// `worker/oxc-transpiler.wasm` so the prebuilt classic worker fetches it beside
// `babel-worker.js`.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmDir = join(root, 'wasm');
const workerDir = join(root, 'worker');
const gluePath = join(wasmDir, 'oxc_transpiler.js');
const dtsPath = join(wasmDir, 'oxc_transpiler.d.ts');
const wasmSrc = join(wasmDir, 'oxc_transpiler_bg.wasm');
const wasmDst = join(workerDir, 'oxc-transpiler.wasm');

if (!existsSync(wasmSrc)) {
  throw new Error(`Missing Oxc WASM binary at ${wasmSrc}. Run wasm-pack in crates/oxc-transpiler-wasm first.`);
}

// Remove wasm-pack's auto-generated package.json / .gitignore inside `wasm/` so
// the directory stays clean and git-trackable.
for (const junk of ['.gitignore', 'package.json', 'README.md']) {
  const p = join(wasmDir, junk);
  if (existsSync(p)) rmSync(p);
}

// 1. Strip the unused `import.meta.url` fallback emitted by wasm-bindgen's `web` target:
// callers always pass `module_or_path` explicitly, and classic Web Workers reject `import.meta` at parse time.
const glue = readFileSync(gluePath, 'utf8');
let patched = glue.replace(
  /module_or_path\s*=\s*new URL\(['"]oxc_transpiler_bg\.wasm['"],\s*import\.meta\.url\);/,
  'throw new Error("oxc_transpiler: module_or_path must be supplied explicitly");',
);

// 2. Inject `__wbg_reset()` so the runtime can cleanly discard a trapped/panicked
// WASM instance and synchronously re-instantiate from its cached WebAssembly.Module.
if (!patched.includes('function __wbg_reset()')) {
  const cachedMemoryVars = [...new Set([...patched.matchAll(/\blet\s+(cached\w*Memory\d+)\s*=/g)].map((m) => m[1]))];
  const resetLines = [
    '    wasm = undefined;',
    '    wasmInstance = undefined;',
    '    wasmModule = undefined;',
    '    __wbg_init_promise = undefined;',
    ...cachedMemoryVars.map((v) => `    ${v} = null;`),
  ];
  const resetFn = `\nexport function __wbg_reset() {\n${resetLines.join('\n')}\n}\n`;
  patched = patched.trimEnd() + '\n' + resetFn;
}

if (patched !== glue) {
  writeFileSync(gluePath, patched, 'utf8');
}

// 3. Keep `wasm/oxc_transpiler.d.ts` in sync with `__wbg_reset()`.
if (existsSync(dtsPath)) {
  const dts = readFileSync(dtsPath, 'utf8');
  if (!dts.includes('export function __wbg_reset(): void;')) {
    writeFileSync(dtsPath, dts.trimEnd() + '\n\nexport function __wbg_reset(): void;\n', 'utf8');
  }
}

mkdirSync(workerDir, { recursive: true });
copyFileSync(wasmSrc, wasmDst);
