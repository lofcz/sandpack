#!/usr/bin/env node
// Keeps `wasm/oxc_transpiler.js` classic-worker safe (no `import.meta.url`) and
// copies the compiled WASM binary into `worker/oxc-transpiler.wasm` so the
// prebuilt classic worker fetches it beside `babel-worker.js`.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmDir = join(root, 'wasm');
const workerDir = join(root, 'worker');
const gluePath = join(wasmDir, 'oxc_transpiler.js');
const wasmSrc = join(wasmDir, 'oxc_transpiler_bg.wasm');
const wasmDst = join(workerDir, 'oxc-transpiler.wasm');

if (!existsSync(wasmSrc)) {
  throw new Error(`Missing Oxc WASM binary at ${wasmSrc}. Run wasm-pack in crates/oxc-transpiler-wasm first.`);
}

// Strip the unused `import.meta.url` fallback emitted by wasm-bindgen's `web` target:
// callers always pass `module_or_path` explicitly, and classic Web Workers reject `import.meta` at parse time.
const glue = readFileSync(gluePath, 'utf8');
const patched = glue.replace(
  /module_or_path\s*=\s*new URL\(['"]oxc_transpiler_bg\.wasm['"],\s*import\.meta\.url\);/,
  'throw new Error("oxc_transpiler: module_or_path must be supplied explicitly");',
);
if (patched !== glue) {
  writeFileSync(gluePath, patched, 'utf8');
}

mkdirSync(workerDir, { recursive: true });
copyFileSync(wasmSrc, wasmDst);
