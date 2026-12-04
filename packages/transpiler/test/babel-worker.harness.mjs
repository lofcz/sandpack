// Phase 01 exit harness (R3-149): the prebuilt classic Babel worker
// (`worker/babel-worker.js`), spawned as a classic worker, answers a `transform`
// request over the MessagePort transport with real compiled output.
//
// A classic Web Worker can't run under node:worker_threads directly (different API:
// `self`/`importScripts`/`MessagePort`), so we evaluate the bundle in a vm context
// that shims those globals, deliver the `{type:'connect'}` handshake with a
// node MessagePort, and speak the WorkerMessageBus wire protocol from the parent side.
//
// Run via `npm run test:worker` (which builds dist + the worker first). Not named
// `*.test.mjs` so it stays out of the golden `npm test` run.
import { test } from '@rstest/core';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { MessageChannel } from 'node:worker_threads';

import { compileMdx, transformBabel, selectReactChain } from '../dist/index.js';
import { CORPUS } from './corpus.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = resolve(HERE, '..', 'worker');
const FIXTURES_DIR = join(HERE, 'fixtures');
const ENTRY = join(WORKER_DIR, 'babel-worker.js');
const CHANNEL = 'sandpack-babel';

function loadWorker(overrides = {}) {
  const listeners = { message: [], error: [] };
  const posted = [];
  const context = {
    console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    TextEncoder,
    TextDecoder,
    URL,
    WebAssembly,
    Uint8Array,
    Int32Array,
    DataView,
    ArrayBuffer,
    location: { href: overrides.href ?? 'https://worker.local/babel-worker.js' },
    fetch: async (u) => {
      const name = new URL(String(u), 'https://worker.local/').pathname.replace(/^.*\//, '');
      const buf = readFileSync(resolve(WORKER_DIR, name));
      return {
        ok: true,
        status: 200,
        bodyUsed: false,
        headers: { get: () => (name.endsWith('.wasm') ? 'application/wasm' : 'application/javascript') },
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      };
    },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    performance,
  };
  // No `process`, `Buffer` or `require`: a worker has none, so a build that
  // reaches for a Node global fails here instead of in the browser.
  context.globalThis = context;
  context.self = context;
  context.window = context;
  context.global = context;
  context.importScripts = (...urls) => {
    for (const u of urls) {
      const p = resolve(WORKER_DIR, u.toString().replace(/^.*\//, ''));
      vm.runInContext(readFileSync(p, 'utf8'), context, { filename: p });
    }
  };
  context.addEventListener = (type, cb) => {
    (listeners[type] ||= []).push(cb);
  };
  context.removeEventListener = (type, cb) => {
    const a = listeners[type] || [];
    const i = a.indexOf(cb);
    if (i >= 0) a.splice(i, 1);
  };
  context.postMessage = (msg) => {
    posted.push(msg);
    overrides.onPostMessage?.(msg);
  };
  vm.createContext(context);
  vm.runInContext(readFileSync(ENTRY, 'utf8'), context, { filename: ENTRY });
  return { listeners, posted };
}

function adapt(port) {
  return {
    postMessage: (msg) => port.postMessage(msg),
    addEventListener: (type, cb) => {
      if (type === 'message') port.on('message', (data) => cb({ data }));
      if (type === 'error') port.on('messageerror', (e) => cb(e));
    },
    removeEventListener: () => {},
    start: () => port.start(),
  };
}

// Spawn the classic worker in the vm shim, complete the handshake, and return a
// `{ request, close }` pair that speaks the WorkerMessageBus wire protocol.
function openWorker(overrides = {}) {
  assert.ok(
    existsSync(ENTRY),
    `worker bundle missing at ${ENTRY} — run "npm run build" first`,
  );

  const { listeners, posted } = loadWorker(overrides);
  const { port1: parentPort, port2: workerPort } = new MessageChannel();

  // deliver the one-time connect handshake carrying the worker's port
  for (const cb of listeners.message.slice()) {
    cb({ data: { type: 'connect' }, ports: [adapt(workerPort)] });
  }

  parentPort.start();
  let msgId = 0;
  const request = (method, ...params) =>
    new Promise((res, rej) => {
      const id = ++msgId;
      const to = setTimeout(() => rej(new Error('worker request timed out')), 20000);
      const onMsg = (data) => {
        if (data && data.channel === CHANNEL && data.id === id) {
          parentPort.off('message', onMsg);
          clearTimeout(to);
          if (data.error) rej(Object.assign(new Error(data.error.message), data.error));
          else res(data.result);
        }
      };
      parentPort.on('message', onMsg);
      parentPort.postMessage({ channel: CHANNEL, id, method, params });
    });

  const dispatchMessage = (data) => {
    for (const cb of listeners.message.slice()) {
      cb({ data });
    }
  };

  return { request, dispatchMessage, posted, close: () => parentPort.close() };
}

test('prebuilt classic worker compiles TS+JSX and collects deps over the MessagePort', async () => {
  const { request, close } = openWorker();

  const SRC = `import {useState} from 'react';
export const Counter = (props: {start: number}) => {
  const [n, setN] = useState<number>(props.start);
  return <button onClick={() => setN(n + 1)}>{n}</button>;
};
`;
  const result = await request('transform', {
    code: SRC,
    filepath: '/app/Counter.tsx',
    config: { presets: ['react'], plugins: [] },
  });

  const code = result?.code ?? '';
  const deps = result?.dependencies;
  const depsArr = deps instanceof Set ? [...deps] : Array.isArray(deps) ? deps : [];

  assert.ok(code.length > 0, 'worker returned empty code');
  assert.doesNotMatch(code, /:\s*number/, 'TypeScript annotations were not stripped');
  assert.match(code, /createElement|\.jsx\b|_jsx/, 'JSX was not compiled');
  assert.ok(depsArr.includes('react'), `dep collection failed (got ${JSON.stringify(depsArr)})`);

  close();
});

// R3-150: the worker now also answers `mdx-compile`. The whole point of moving the
// MDX compile into the worker is that the compiled bytes must be IDENTICAL to the
// in-process `compileMdx` the CLI runs (MDX_CONTENT_COLLECTIONS_SPEC §1.1) — and it
// must run in a DOM-free worker (the reason it historically compiled in-iframe).
// The vm shim above provides NO `document`, so a regression to a DOM-using package
// variant (e.g. decode-named-character-reference's browser build) fails here.
test('worker helper deduplication preserves compiler output across the source corpus', async () => {
  const { request, close } = openWorker();
  try {
    for (const c of CORPUS.filter((c) => /\.[cm]?[jt]sx?$/.test(c.file))) {
      const data = {
        code: readFileSync(join(FIXTURES_DIR, c.file), 'utf8'),
        filepath: c.path,
        config: selectReactChain(c.path).babelConfig,
      };
      const expected = await transformBabel(data);
      const actual = await request('transform', data);
      assert.equal(actual.code, expected.code, c.id);
      assert.deepEqual([...actual.dependencies], [...expected.dependencies], c.id);
    }
  } finally {
    close();
  }
});

test('worker `mdx-compile` is byte-identical to in-process compileMdx across the MDX corpus', async () => {
  const { request, close } = openWorker();
  const mdxCases = CORPUS.filter((c) => /\.mdx?$/.test(c.file));
  assert.ok(mdxCases.length >= 3, 'expected several MDX fixtures in the corpus');

  for (const c of mdxCases) {
    const source = readFileSync(join(FIXTURES_DIR, c.file), 'utf8');
    const [expected, viaWorker] = await Promise.all([
      compileMdx(source, c.path),
      request('mdx-compile', { code: source, path: c.path }),
    ]);
    assert.equal(viaWorker, expected, `worker mdx-compile drifted from compileMdx for ${c.id}`);
  }

  close();
});

test('worker `mdx-compile` surfaces a positioned error for malformed MDX', async () => {
  const { request, close } = openWorker();
  // An unterminated JSX expression — @mdx-js/mdx reports a line/column.
  await assert.rejects(
    () => request('mdx-compile', { code: '# ok\n\n<Broken\n', path: '/app/content/bad.mdx' }),
    (err) => {
      assert.ok(err instanceof Error);
      // line/column ride across the transport as own props (serializeError spread).
      assert.equal(typeof err.line, 'number', 'expected a line number on the error');
      return true;
    },
  );
  close();
});

test('worker recovers synchronously from WASM trap (3000 nested parens) and compiles the next file cleanly', async () => {
  const { request, close } = openWorker();
  try {
    const deep = `export const x = ${'('.repeat(3000)}1${')'.repeat(3000)};`;
    await assert.rejects(() =>
      request('transform', {
        code: deep,
        filepath: '/app/deep.js',
        config: { presets: ['react'], plugins: [] },
      }),
    );
    const recovered = await request('transform', {
      code: 'export const ok = 42;',
      filepath: '/app/ok.ts',
      config: { presets: ['react'], plugins: [] },
    });
    assert.match(recovered.code, /exports\.ok = ok;/);
  } finally {
    close();
  }
});

test('worker supports blob: self.location.href and prewarm populates in-memory LRU without IndexedDB', async () => {
  let resolvePrewarm;
  const prewarmDone = new Promise((r) => { resolvePrewarm = r; });
  const { request, dispatchMessage, close } = openWorker({
    href: 'blob:https://worker.local/550e8400-e29b-41d4-a716-446655440000',
    onPostMessage(msg) {
      if (msg?.type === 'prewarm-done') resolvePrewarm(msg);
    },
  });
  try {
    const file = {
      code: "import { x } from 'pkg-a';\nexport const v = x;",
      filepath: '/app/a.ts',
      config: { presets: ['react'], plugins: [] },
    };
    dispatchMessage({ type: 'prewarm', id: 'pw-1', files: [file] });
    const done = await prewarmDone;
    assert.equal(done.id, 'pw-1');
    assert.deepEqual([...done.specifiers], ['pkg-a']);

    // Follow-up request hits the in-memory LRU populated by prewarm
    const res = await request('transform', file);
    assert.match(res.code, /require\("pkg-a"\)/);
  } finally {
    close();
  }
});
