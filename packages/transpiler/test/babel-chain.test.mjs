// What the Babel chain must keep emitting whatever Babel's own defaults are:
// these are the places where Babel 8 changed a default the compiled modules
// depend on.
import { test } from '@rstest/core';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import {
  transformBabel,
  augmentDependencies,
  PLAIN_BABEL_CONFIG,
  REACT_REFRESH_BABEL_CONFIG,
} from '../dist/index.js';

const plain = async (code, filepath = '/app/src/x.ts') =>
  (await transformBabel({ code, filepath, config: PLAIN_BABEL_CONFIG })).code.replace(/\n\/\/# sourceMappingURL=.*$/, '');

test('modules compile to CommonJS', async () => {
  const code = await plain("import a from './a';\nexport const b = a;\nexport default b;");
  assert.match(code, /^"use strict";/);
  assert.match(code, /Object\.defineProperty\(exports, "__esModule"/);
  assert.match(code, /require\("\.\/a"\)/);
  assert.doesNotMatch(code, /^\s*(import|export)\s/m);
});

test('JSX compiles to the production automatic runtime whatever NODE_ENV is', async () => {
  const source = 'export const a = <p className="x">hi</p>;';
  const before = process.env.NODE_ENV;
  const outputs = [];
  try {
    for (const env of ['development', 'production', 'test', undefined]) {
      if (env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = env;
      // a config the chain has not seen, so nothing is answered from a cache
      const config = { presets: [['react', { runtime: 'automatic' }]], plugins: [], env };
      outputs.push((await transformBabel({ code: source, filepath: '/app/src/x.jsx', config })).code);
    }
  } finally {
    if (before === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = before;
  }
  assert.equal(new Set(outputs).size, 1, 'the output depends on NODE_ENV');
  assert.match(outputs[0], /require\("react\/jsx-runtime"\)/);
  assert.match(outputs[0], /\.jsx\)\("p"/);
  assert.doesNotMatch(outputs[0], /jsx-dev-runtime|__source|__self|fileName/);
});

test('an import used only as a type is dropped', async () => {
  const code = await plain(
    "import { Props, helper } from './types';\nimport Shape from './shape';\nexport const f = (p: Props, s: Shape) => helper(p);",
  );
  assert.match(code, /require\("\.\/types"\)/);
  assert.doesNotMatch(code, /shape/, 'a type-only import must not become a require()');
  assert.doesNotMatch(code, /Props/);
});

test('TypeScript fields without an initializer define nothing', async () => {
  const code = await plain(
    [
      'class Base { value = 1; }',
      'export class Model extends Base {',
      '  value: number;',
      '  label?: string;',
      '  ready!: boolean;',
      '  static count: number;',
      '  #hidden: number;',
      '  kept = 2;',
      '  declare declared: string;',
      '}',
    ].join('\n'),
  );
  assert.doesNotMatch(code, /^\s*(value|label|ready|static count|declared);$/m, code);
  assert.match(code, /#hidden;/);
  assert.match(code, /kept = 2;/);

  const module = { exports: {} };
  new Function('exports', 'module', code)(module.exports, module);
  const model = new module.exports.Model();
  assert.equal(model.value, 1, 'a redeclared field must not reset what the parent class assigned');
  assert.deepEqual(Object.keys(model), ['value', 'kept']);
  assert.equal(Object.hasOwn(module.exports.Model, 'count'), false);
});

test('a JavaScript field without an initializer is a real field', async () => {
  const code = await plain('export class A { x; static y; }', '/app/src/x.js');
  assert.match(code, /^\s*x;$/m);
  assert.match(code, /static y;/);
});

test('text Babel writes itself keeps its characters', async () => {
  const code = await plain('export const a = <p title="žluťoučký">Příliš – „ok“ 😀</p>;', '/app/src/x.tsx');
  assert.match(code, /title: "žluťoučký"/);
  assert.match(code, /children: "Příliš – „ok“ 😀"/);
});

test('a chain that names the retired resource-management plugin still compiles `using`', async () => {
  const source = 'export function read(open) {\n  using handle = open();\n  return handle.read();\n}';
  const legacy = {
    presets: [['react', { runtime: 'automatic' }]],
    plugins: [['react-refresh/babel', { skipEnvCheck: true }], '@babel/plugin-proposal-explicit-resource-management'],
  };
  const fromLegacy = await transformBabel({ code: source, filepath: '/app/src/r.js', config: legacy });
  const fromCurrent = await transformBabel({ code: source, filepath: '/app/src/r.js', config: REACT_REFRESH_BABEL_CONFIG });
  assert.equal(fromLegacy.code, fromCurrent.code);
  assert.deepEqual([...fromLegacy.dependencies], [...fromCurrent.dependencies]);
  assert.match(fromCurrent.code, /_usingCtx/);
  assert.doesNotMatch(fromCurrent.code, /\busing handle\b/);
});

test('target polyfills exist in the core-js release materials install', async () => {
  const require = createRequire(import.meta.url);
  const corejsRoot = dirname(require.resolve('core-js/package.json'));
  const installed = JSON.parse(readFileSync(join(corejsRoot, 'package.json'), 'utf8')).version;
  assert.equal(installed, augmentDependencies({})['core-js'], 'the test must check the release materials get');

  const compat = require('core-js-compat');
  const { list } = compat({ targets: '> 2.5%, not ie 11, not dead, not op_mini all', version: '3.51' });
  assert.ok(list.length > 0, 'expected target core-js modules');
  for (const name of list) {
    assert.ok(existsSync(join(corejsRoot, `modules/${name}.js`)), `core-js/modules/${name}.js is not in core-js ${installed}`);
  }
});

test('a chain is resolved once per config and never shared between configs', async () => {
  const source = 'export const a = <p>x</p>;';
  const classic = { presets: [['react', { runtime: 'classic' }]] };
  const first = await transformBabel({ code: source, filepath: '/app/src/x.jsx', config: PLAIN_BABEL_CONFIG });
  const other = await transformBabel({ code: source, filepath: '/app/src/x.jsx', config: classic });
  const again = await transformBabel({ code: source, filepath: '/app/src/x.jsx', config: structuredClone(PLAIN_BABEL_CONFIG) });
  assert.equal(again.code, first.code);
  assert.match(first.code, /jsx-runtime/);
  assert.match(other.code, /React\.createElement/);
});

test('ESM live bindings, hoisted functions, and circular imports work at runtime', async () => {
  const counterSrc = 'export let count = 0;\nexport function inc() { count++; return count; }\nexport function set(v: number) { count = v; }';
  const consumerSrc = "import { count, inc, set } from './counter';\nexport function run() { const a = count; inc(); const b = count; set(10); return [a, b, count]; }";

  const cMod = { exports: {} };
  const cOut = await plain(counterSrc, '/app/src/counter.ts');
  new Function('exports', 'module', 'require', cOut)(cMod.exports, cMod, () => ({}));
  assert.equal(Object.getOwnPropertyDescriptor(cMod.exports, 'count').get, undefined, 'local exports must remain plain values for React Fast Refresh');

  const uMod = { exports: {} };
  const uOut = await plain(consumerSrc, '/app/src/consumer.ts');
  new Function('exports', 'module', 'require', uOut)(uMod.exports, uMod, (s) => (s === './counter' ? cMod.exports : {}));
  assert.deepEqual(uMod.exports.run(), [0, 1, 10]);
});
