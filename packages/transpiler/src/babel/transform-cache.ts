// What a file compiles to is decided by its source, its path, the chain's
// config and this package's version, and by nothing else: the pre-transpiled
// artifacts rest on the same guarantee. So the worker keeps what it compiled
// and answers the same question again without running Babel. A kit of
// components vendored into every material is the same thirteen files each
// time, and a material opened again is all the same files.
//
// The worker is the only writer and derives every key from the request itself,
// so the code a page receives for a file is always the code this chain makes
// of it. The sandboxed page that asks cannot name a key or supply a result.
import { TRANSPILER_VERSION } from '../version';
import type { BabelTransformResult, ITransformData } from './transform';

export interface TransformStore {
  get(key: string): Promise<BabelTransformResult | undefined>;
  set(key: string, result: BabelTransformResult): Promise<void>;
}

const DATABASE = 'sandpack-transform-cache';
const STORE = 'transforms';
const USED = 'used';
// Kept by last use. A material is a few dozen files, so this is hundreds of
// materials and kits, and the budget bounds what one very large file can take.
const MAX_ENTRIES = 4000;
const MAX_CHARS = 48 * 1024 * 1024;
// A hit is not written back more often than this: reading must stay cheap.
const TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const PRUNE_DELAY_MS = 20_000;

interface Entry {
  key: string;
  result: BabelTransformResult;
  chars: number;
  used: number;
}

const settled = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** The key of one request: every input the output depends on, and nothing else. */
export async function transformKey(data: ITransformData): Promise<string> {
  const parts = [TRANSPILER_VERSION, data.filepath, JSON.stringify(data.config ?? null), data.code];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\0')));
  let hex = '';
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** Drops the entries used longest ago, once the store is over its budget. */
async function prune(database: IDBDatabase): Promise<void> {
  const store = database.transaction(STORE, 'readwrite').objectStore(STORE);
  let entries = 0;
  let chars = 0;
  await new Promise<void>((resolve, reject) => {
    const cursor = store.index(USED).openCursor(null, 'prev');
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return resolve();
      entries += 1;
      chars += (at.value as Entry).chars;
      if (entries > MAX_ENTRIES || chars > MAX_CHARS) at.delete();
      at.continue();
    };
  });
}

function openStore(): TransformStore | undefined {
  if (typeof indexedDB === 'undefined') return undefined;
  let database: Promise<IDBDatabase> | undefined;
  const open = (): Promise<IDBDatabase> => {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE, { keyPath: 'key' }).createIndex(USED, USED);
      };
      request.onsuccess = () => {
        const opened = request.result;
        // Another tab upgrading or deleting the database must not be held up.
        opened.onversionchange = () => {
          opened.close();
          database = undefined;
        };
        setTimeout(() => void prune(opened).catch(() => undefined), PRUNE_DELAY_MS);
        resolve(opened);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('The transform cache is blocked'));
    });
    // A failed open is tried again by the next request.
    database.catch(() => {
      database = undefined;
    });
    return database;
  };
  // Hot in-memory layer in front of IndexedDB so host-prewarmed files and
  // repeated lookups within one worker lifetime avoid IDB round-trips.
  const MAX_MEM_ENTRIES = 256;
  const mem = new Map<string, BabelTransformResult>();
  const remember = (key: string, result: BabelTransformResult) => {
    if (mem.size >= MAX_MEM_ENTRIES) {
      const oldest = mem.keys().next().value;
      if (oldest !== undefined) mem.delete(oldest);
    }
    mem.set(key, result);
  };
  return {
    async get(key) {
      const hot = mem.get(key);
      if (hot) return hot;
      const opened = await open();
      const entry = (await settled(opened.transaction(STORE).objectStore(STORE).get(key))) as Entry | undefined;
      if (!entry) return undefined;
      remember(key, entry.result);
      if (Date.now() - entry.used > TOUCH_INTERVAL_MS) {
        opened.transaction(STORE, 'readwrite').objectStore(STORE).put({ ...entry, used: Date.now() });
      }
      return entry.result;
    },
    async set(key, result) {
      remember(key, result);
      const entry: Entry = { key, result, chars: result.code.length, used: Date.now() };
      await settled((await open()).transaction(STORE, 'readwrite').objectStore(STORE).put(entry));
    },
  };
}

let shared: TransformStore | undefined | null = null;

/**
 * `transform` for a request, from the store when this version has compiled the
 * same request before. The store only ever saves time: one that is missing,
 * full or failing leaves the answer to `transform`, and a failed compile is
 * never kept.
 */
export async function cachedTransform(
  data: ITransformData,
  transform: (data: ITransformData) => Promise<BabelTransformResult>,
  store: TransformStore | undefined = (shared ??= openStore()),
): Promise<BabelTransformResult> {
  if (!store || typeof data?.code !== 'string') return transform(data);
  let key: string;
  try {
    key = await transformKey(data);
    const kept = await store.get(key);
    if (kept && typeof kept.code === 'string') return kept;
  } catch {
    return transform(data);
  }
  const result = await transform(data);
  void store.set(key, result).catch(() => undefined);
  return result;
}
