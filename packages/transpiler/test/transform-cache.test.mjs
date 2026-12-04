// The worker answers a transform it has compiled before from its store. These
// run the built entry the worker bundles, with a store of their own.
import { test } from '@rstest/core';
import assert from 'node:assert/strict';

import { cachedTransform, openStore, transformBabel, transformKey } from '../dist/babel/worker-api.js';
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

test('openStore provides true in-memory LRU (entry + char budget) even without IndexedDB', async () => {
  const store = openStore();
  assert.equal(typeof store.get, 'function');
  assert.equal(typeof store.getMany, 'function');
  assert.equal(typeof store.set, 'function');
  assert.equal(typeof store.flush, 'function');

  // Populate 256 entries, then touch k0 so k0 becomes MRU and k1 becomes LRU
  for (let i = 0; i < 256; i++) {
    await store.set(`k${i}`, { code: `c${i}`, dependencies: new Set() });
  }
  assert.equal((await store.get('k0'))?.code, 'c0');
  // Adding k256 must evict k1 (LRU), NOT k0 (just touched!)
  await store.set('k256', { code: 'c256', dependencies: new Set() });
  assert.equal((await store.get('k0'))?.code, 'c0');
  assert.equal(await store.get('k1'), undefined);

  // Batch lookup via getMany hits mem directly
  const many = await store.getMany(['k0', 'k1', 'k256']);
  assert.equal(many[0]?.code, 'c0');
  assert.equal(many[1], undefined);
  assert.equal(many[2]?.code, 'c256');

  // Char budget (16 MB): storing three 6 MB entries evicts the oldest
  const big = 'x'.repeat(6 * 1024 * 1024);
  await store.set('big1', { code: big, dependencies: new Set() });
  await store.set('big2', { code: big, dependencies: new Set() });
  await store.set('big3', { code: big, dependencies: new Set() });
  assert.equal(await store.get('big1'), undefined);
  assert.equal((await store.get('big3'))?.code.length, big.length);
});

test('transformKey falls back to a deterministic 128-bit hash when crypto.subtle is absent', async () => {
  const origCrypto = globalThis.crypto;
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
  try {
    const k1 = await transformKey(request('export const a = 1;'));
    const k2 = await transformKey(request('export const a = 1;'));
    const k3 = await transformKey(request('export const a = 2;'));
    assert.match(k1, /^[0-9a-f]{32}$/);
    assert.equal(k1, k2);
    assert.notEqual(k1, k3);
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: origCrypto, configurable: true, writable: true });
  }
});

test('openStore batches writes into one IDB transaction and suppresses QuotaExceededError', async () => {
  const origIDB = globalThis.indexedDB;
  let readwriteTxCount = 0;
  let readonlyTxCount = 0;
  let preventedCount = 0;
  let failWrites = false;
  const rows = new Map();

  const makeReq = (run) => {
    const req = {};
    queueMicrotask(() => run(req));
    return req;
  };
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    onversionchange: null,
    onclose: null,
    close() {},
    transaction(_store, mode = 'readonly') {
      if (mode === 'readwrite') readwriteTxCount += 1;
      else readonlyTxCount += 1;
      const tx = { oncomplete: null, onerror: null, onabort: null };
      let pending = 0;
      const finishOne = () => {
        pending -= 1;
        if (pending === 0) queueMicrotask(() => tx.oncomplete?.());
      };
      tx.objectStore = () => ({
        get(key) {
          pending += 1;
          return makeReq((req) => {
            req.result = rows.get(key);
            req.onsuccess?.();
            finishOne();
          });
        },
        put(entry) {
          pending += 1;
          return makeReq((req) => {
            if (failWrites) {
              req.error = new Error('QuotaExceededError');
              req.onerror?.({ preventDefault() { preventedCount += 1; } });
              tx.onerror?.({ preventDefault() { preventedCount += 1; } });
            } else {
              rows.set(entry.key, entry);
              req.onsuccess?.();
              finishOne();
            }
          });
        },
        index: () => ({ openCursor: () => makeReq((req) => { req.result = null; req.onsuccess?.(); }) }),
      });
      return tx;
    },
  };

  globalThis.indexedDB = {
    open() {
      return makeReq((req) => {
        req.result = fakeDb;
        req.onsuccess?.();
      });
    },
  };
  try {
    const store = openStore();
    await store.set('a', { code: '1', dependencies: new Set(['x']) });
    await store.set('b', { code: '2', dependencies: new Set(['y']) });
    await store.set('c', { code: '3', dependencies: new Set(['z']) });
    await store.flush();
    assert.equal(readwriteTxCount, 1, 'all 3 writes must coalesce into 1 readwrite transaction');
    assert.equal(rows.size, 3);

    // Fresh store instance reads all 3 from IDB in 1 readonly transaction via getMany
    const store2 = openStore();
    const found = await store2.getMany(['a', 'b', 'c']);
    assert.equal(readonlyTxCount, 1, 'getMany must use 1 readonly transaction');
    assert.deepEqual(found.map((r) => r?.code), ['1', '2', '3']);

    // QuotaExceededError must call preventDefault() and never throw uncaught
    failWrites = true;
    await store.set('d', { code: '4', dependencies: new Set() });
    await store.flush();
    assert.ok(preventedCount > 0, 'expected IDB error events to call preventDefault()');
  } finally {
    globalThis.indexedDB = origIDB;
  }
});
