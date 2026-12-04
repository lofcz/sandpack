// The worker answers a transform it has compiled before from its store. These
// run the built entry the worker bundles, with a store of their own.
import { test } from '@rstest/core';
import assert from 'node:assert/strict';

import { cachedTransform, transformBabel, transformKey } from '../dist/babel/worker-api.js';
import { selectReactChain } from '../dist/index.js';

const memoryStore = () => {
  const kept = new Map();
  return { kept, get: async (key) => kept.get(key), set: async (key, result) => void kept.set(key, result) };
};
const counted = (transform) => {
  const run = (data) => {
    run.calls += 1;
    return transform(data);
  };
  run.calls = 0;
  return run;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const request = (code, filepath = '/app/App.tsx') => ({ code, filepath, config: selectReactChain(filepath).babelConfig });

test('the same request is compiled once and then answered from the store', async () => {
  const store = memoryStore();
  const transform = counted(transformBabel);
  const data = request('export const App = () => <p>Ahoj</p>;');
  const first = await cachedTransform(data, transform, store);
  await settle();
  const second = await cachedTransform({ ...data }, transform, store);
  assert.equal(transform.calls, 1);
  assert.equal(second.code, first.code);
  assert.deepEqual([...second.dependencies], [...first.dependencies]);
  assert.equal(second.code, (await transformBabel(data)).code);
});

test('the key covers the source, the path and the config', async () => {
  const data = request('export const a = 1;');
  const key = await transformKey(data);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(await transformKey({ ...data }), key);
  assert.notEqual(await transformKey({ ...data, code: 'export const a = 2;' }), key);
  assert.notEqual(await transformKey({ ...data, filepath: '/app/Other.tsx' }), key);
  assert.notEqual(await transformKey({ ...data, config: { ...data.config, extra: true } }), key);
  // A path cannot be made to read as part of the source of another request.
  assert.notEqual(await transformKey({ code: 'b', filepath: '/a', config: null }), await transformKey({ code: '', filepath: '/a\0b', config: null }));
});

test('a compile that fails is not kept, and is reported each time', async () => {
  const store = memoryStore();
  const transform = counted(transformBabel);
  const broken = request('export const App = () => <p>;');
  await assert.rejects(cachedTransform(broken, transform, store));
  await settle();
  await assert.rejects(cachedTransform(broken, transform, store));
  assert.equal(transform.calls, 2);
  assert.equal(store.kept.size, 0);
});

test('a store that fails or holds something else leaves the answer to the compiler', async () => {
  const data = request('export const a = 1;');
  const expected = (await transformBabel(data)).code;
  const failing = { get: async () => { throw new Error('quota'); }, set: async () => { throw new Error('quota'); } };
  assert.equal((await cachedTransform(data, transformBabel, failing)).code, expected);
  const foreign = { get: async () => ({ nothing: true }), set: async () => { throw new Error('quota'); } };
  assert.equal((await cachedTransform(data, transformBabel, foreign)).code, expected);
  await settle();
});

test('without a store every request is compiled', async () => {
  const transform = counted(transformBabel);
  const data = request('export const a = 1;');
  await cachedTransform(data, transform, undefined);
  await cachedTransform(data, transform, undefined);
  assert.equal(transform.calls, 2);
});
