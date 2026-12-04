import { fileURLToPath } from 'node:url';

import { defineConfig, type LibConfig } from '@rslib/core';

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// `src/index.ts` is the package root both the CLI and the sandbox iframe consume.
// `src/babel/worker-api.ts` (→ `dist/babel/worker-api.js`) is the narrow surface
// the transform worker and tests consume. `src/css.ts` is shared with authoring
// without loading Oxc or MDX, and `src/runtime.ts` is the compiler-free entry of
// the preview iframe.
const entries = {
  index: './src/index.ts',
  'babel/worker-api': './src/babel/worker-api.ts',
  css: './src/css.ts',
  runtime: './src/runtime.ts',
};

const dts = { bundle: true, autoExtension: true };

const esmEntry = (name: keyof typeof entries, extra: Partial<LibConfig> = {}): LibConfig => ({
  id: `esm-${name.replace('/', '-')}`,
  format: 'esm',
  source: { entry: { [name]: entries[name] } },
  dts,
  ...extra,
});

const withInlineRuntime: Partial<LibConfig> = {
  tools: {
    rspack: (config) => {
      config.output ??= {};
      config.output.library = { type: 'module' };
      config.optimization ??= {};
      config.optimization.concatenateModules = true;
    },
  },
};

const esm = [
  esmEntry('index', withInlineRuntime),
  esmEntry('babel/worker-api', withInlineRuntime),
  esmEntry('css'),
  esmEntry('runtime'),
];

const classicWorkerBase = (id: string, entry: Record<string, string>, extraAlias?: Record<string, string>): LibConfig => ({
  id,
  format: 'iife',
  source: {
    entry,
    define: { 'process.env.NODE_ENV': '"production"' },
  },
  output: {
    target: 'web',
    distPath: { root: 'worker' },
    autoExternal: false,
    // Classic script, not a module: keep the IIFE wrapper intact.
    minify: { jsOptions: { minimizerOptions: { module: false } } },
    sourceMap: false,
    legalComments: 'none',
    cleanDistPath: false,
  },
  resolve: extraAlias ? { alias: extraAlias } : undefined,
  tools: {
    rspack: (config) => {
      config.target = 'webworker';
      config.resolve ??= {};
      config.resolve.conditionNames = ['worker', '...'];
    },
  },
});

// 1. Primary classic transform worker: Oxc WASM glue + IDB cache + transport (~12 KB JS).
//    Fetches sibling `oxc-transpiler.wasm` on boot and lazy-loads `mdx-worker-chunk.js`
//    only if an `.md`/`.mdx` file is compiled.
const worker = classicWorkerBase(
  'worker',
  { 'babel-worker': './worker-src/babel-worker.ts' },
  { [fromRoot('./src/babel/oxc-runtime.ts')]: fromRoot('./src/babel/oxc-runtime.worker.ts') },
);

// 2. Lazy-loaded MDX compiler chunk (`worker/mdx-worker-chunk.js`).
const workerMdx = classicWorkerBase('worker-mdx', {
  'mdx-worker-chunk': './worker-src/mdx-worker-chunk.ts',
});

export default defineConfig({
  lib: [...esm, { id: 'cjs', format: 'cjs', source: { entry: entries }, dts }, worker, workerMdx],
  syntax: 'es2020',
  output: {
    sourceMap: true,
    autoExternal: { exclude: ['@immediately-run/mdx-plugins'] },
  },
});
