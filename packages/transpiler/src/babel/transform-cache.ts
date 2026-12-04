// What a file compiles to is decided by its source, its path, the chain's
// config and this package's version, and by nothing else: the pre-transpiled
// artifacts rest on the same guarantee. So the worker keeps what it compiled
// and answers the same question again without running Oxc. A kit of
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
  getMany?(keys: string[]): Promise<(BabelTransformResult | undefined)[]>;
  flush?(): Promise<void>;
  warm?(): void;
}

const DATABASE = 'sandpack-transform-cache';
const STORE = 'transforms';
const USED = 'used';
// Kept by last use. A material is a few dozen files, so this is hundreds of
// materials and kits, and the budget bounds what one very large file can take.
const MAX_ENTRIES = 4000;
const MAX_CHARS = 48 * 1024 * 1024;
// Hot in-memory LRU layer independent of IndexedDB.
const MAX_MEM_ENTRIES = 256;
const MAX_MEM_CHARS = 16 * 1024 * 1024;
// A hit is not written back more often than this: reading must stay cheap.
const TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const PRUNE_DELAY_MS = 20_000;
const WRITE_BATCH_DELAY_MS = 16;

const encoder = new TextEncoder();

interface Entry {
  key: string;
  result: BabelTransformResult;
  chars: number;
  used: number;
}

const silenceError = (e: Event) => {
  e.preventDefault?.();
};

/** Fast synchronous 128-bit fallback hash for non-secure contexts where `crypto.subtle` is absent. */
function fallbackHash128(bytes: Uint8Array): string {
  let h1 = 0xdeadbeef ^ bytes.length;
  let h2 = 0x41c6ce57 ^ bytes.length;
  let h3 = 0x9e3779b9 ^ bytes.length;
  let h4 = 0x85ebca6b ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    h1 = Math.imul(h1 ^ b, 0x85ebca6b);
    h2 = Math.imul(h2 ^ b, 0xc2b2ae35);
    h3 = Math.imul(h3 ^ b, 0x27d4eb2f);
    h4 = Math.imul(h4 ^ b, 0x165667b1);
    h1 = (h1 << 13) | (h1 >>> 19);
    h2 = (h2 << 15) | (h2 >>> 17);
    h3 = (h3 << 11) | (h3 >>> 21);
    h4 = (h4 << 17) | (h4 >>> 15);
    h1 ^= h2;
    h3 ^= h4;
  }
  const mix = (x: number): string => {
    x ^= x >>> 16;
    x = Math.imul(x, 0x85ebca6b);
    x ^= x >>> 13;
    x = Math.imul(x, 0xc2b2ae35);
    x ^= x >>> 16;
    return (x >>> 0).toString(16).padStart(8, '0');
  };
  return (
    mix(h1 ^ h3) +
    mix(h2 ^ h4) +
    mix(h3 ^ h1 ^ 0x517cc1b7) +
    mix(h4 ^ h2 ^ 0x9e3779b9)
  );
}

/** The key of one request: every input the output depends on, and nothing else. */
export async function transformKey(data: ITransformData): Promise<string> {
  const payload = `${TRANSPILER_VERSION}\0${data.filepath}\0${JSON.stringify(data.config ?? null)}\0${data.code}`;
  const bytes = encoder.encode(payload);
  if (typeof crypto !== 'undefined' && typeof crypto.subtle?.digest === 'function') {
    try {
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      let hex = '';
      for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0');
      return hex;
    } catch {
      // Fall through to synchronous 128-bit hash if subtle.digest fails.
    }
  }
  return fallbackHash128(bytes);
}

function getIndexedDB(): IDBFactory | undefined {
  try {
    return typeof indexedDB !== 'undefined' ? indexedDB : undefined;
  } catch {
    return undefined;
  }
}

/** Drops the entries used longest ago, once the store is over its budget. */
async function prune(database: IDBDatabase): Promise<void> {
  const tx = database.transaction(STORE, 'readwrite');
  tx.onerror = silenceError;
  tx.onabort = silenceError;
  const store = tx.objectStore(STORE);
  let entries = 0;
  let chars = 0;
  await new Promise<void>((resolve) => {
    const cursor = store.index(USED).openCursor(null, 'prev');
    cursor.onerror = (e) => {
      silenceError(e);
      resolve();
    };
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return resolve();
      entries += 1;
      chars += (at.value as Entry).chars;
      if (entries > MAX_ENTRIES || chars > MAX_CHARS) {
        try {
          const delReq = at.delete();
          delReq.onerror = silenceError;
        } catch {
          // ignore
        }
      }
      at.continue();
    };
  });
}

export function openStore(): TransformStore {
  // Hot in-memory LRU layer completely decoupled from IndexedDB: ALWAYS works
  // even when `indexedDB` is undefined, blocked, or throws SecurityError (Safari Private Mode).
  const mem = new Map<string, BabelTransformResult>();
  let memChars = 0;

  const memGet = (key: string): BabelTransformResult | undefined => {
    const hot = mem.get(key);
    if (!hot) return undefined;
    // True LRU: refresh recency on hit.
    mem.delete(key);
    mem.set(key, hot);
    return hot;
  };

  const remember = (key: string, result: BabelTransformResult) => {
    const chars = result.code.length;
    const prev = mem.get(key);
    if (prev) {
      memChars -= prev.code.length;
      mem.delete(key);
    }
    if (chars > MAX_MEM_CHARS) return;
    while (mem.size >= MAX_MEM_ENTRIES || (mem.size > 0 && memChars + chars > MAX_MEM_CHARS)) {
      const oldestKey = mem.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = mem.get(oldestKey);
      mem.delete(oldestKey);
      if (oldestVal) memChars -= oldestVal.code.length;
    }
    mem.set(key, result);
    memChars += chars;
  };

  let database: Promise<IDBDatabase> | undefined;
  let idbDisabled = false;

  const open = (): Promise<IDBDatabase | undefined> => {
    if (idbDisabled) return Promise.resolve(undefined);
    const factory = getIndexedDB();
    if (!factory) return Promise.resolve(undefined);
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = factory.open(DATABASE, 1);
      } catch (err) {
        idbDisabled = true;
        reject(err);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'key' }).createIndex(USED, USED);
        }
      };
      request.onsuccess = () => {
        const opened = request.result;
        // Another tab upgrading or deleting the database must not be held up.
        opened.onversionchange = () => {
          opened.close();
          database = undefined;
        };
        opened.onclose = () => {
          database = undefined;
        };
        setTimeout(() => void prune(opened).catch(() => undefined), PRUNE_DELAY_MS);
        resolve(opened);
      };
      request.onerror = (e) => {
        silenceError(e);
        reject(request.error);
      };
      request.onblocked = () => reject(new Error('The transform cache is blocked'));
    });
    // A failed open is tried again by the next request unless permanently disabled.
    return database.catch(() => {
      database = undefined;
      return undefined;
    });
  };

  // Coalesced background write batch: collects `set()` and stale-entry touches into
  // a single `readwrite` transaction to eliminate cold-start IDB lock contention.
  const pendingWrites = new Map<string, Entry>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let inflightFlush: Promise<void> | null = null;

  const flushBatch = async (): Promise<void> => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingWrites.size === 0) return;
    const opened = await open();
    if (!opened) {
      pendingWrites.clear();
      return;
    }
    while (pendingWrites.size > 0) {
      const batch = [...pendingWrites.values()];
      pendingWrites.clear();
      await new Promise<void>((resolve) => {
        try {
          const tx = opened.transaction(STORE, 'readwrite');
          tx.onerror = (e) => {
            silenceError(e);
            resolve();
          };
          tx.onabort = (e) => {
            silenceError(e);
            resolve();
          };
          tx.oncomplete = () => resolve();
          const objStore = tx.objectStore(STORE);
          for (const entry of batch) {
            const req = objStore.put(entry);
            req.onerror = silenceError;
          }
        } catch {
          resolve();
        }
      });
    }
  };

  const scheduleFlush = () => {
    if (flushTimer !== null || idbDisabled || !getIndexedDB()) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      inflightFlush = flushBatch().finally(() => {
        inflightFlush = null;
      });
    }, WRITE_BATCH_DELAY_MS);
  };

  const queueWrite = (entry: Entry) => {
    if (idbDisabled || !getIndexedDB()) return;
    pendingWrites.set(entry.key, entry);
    scheduleFlush();
  };

  const readOne = async (opened: IDBDatabase, key: string): Promise<Entry | undefined> =>
    new Promise((resolve) => {
      try {
        const tx = opened.transaction(STORE, 'readonly');
        tx.onerror = (e) => {
          silenceError(e);
          resolve(undefined);
        };
        tx.onabort = (e) => {
          silenceError(e);
          resolve(undefined);
        };
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => resolve(req.result as Entry | undefined);
        req.onerror = (e) => {
          silenceError(e);
          resolve(undefined);
        };
      } catch {
        resolve(undefined);
      }
    });

  return {
    warm() {
      void open();
    },

    async get(key) {
      const hot = memGet(key);
      if (hot) return hot;
      const pending = pendingWrites.get(key);
      if (pending) {
        remember(key, pending.result);
        return pending.result;
      }
      const opened = await open();
      if (!opened) return undefined;
      const entry = await readOne(opened, key);
      if (!entry || !entry.result) return undefined;
      remember(key, entry.result);
      if (Date.now() - entry.used > TOUCH_INTERVAL_MS) {
        queueWrite({ ...entry, used: Date.now() });
      }
      return entry.result;
    },

    async getMany(keys) {
      const out = new Array<BabelTransformResult | undefined>(keys.length);
      const missedIndices: number[] = [];
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const hot = memGet(key);
        if (hot) {
          out[i] = hot;
          continue;
        }
        const pending = pendingWrites.get(key);
        if (pending) {
          remember(key, pending.result);
          out[i] = pending.result;
          continue;
        }
        missedIndices.push(i);
      }
      if (missedIndices.length === 0) return out;

      const opened = await open();
      if (!opened) return out;

      const now = Date.now();
      await new Promise<void>((resolve) => {
        try {
          const tx = opened.transaction(STORE, 'readonly');
          tx.onerror = (e) => {
            silenceError(e);
            resolve();
          };
          tx.onabort = (e) => {
            silenceError(e);
            resolve();
          };
          const objStore = tx.objectStore(STORE);
          let remaining = missedIndices.length;
          const done = () => {
            remaining -= 1;
            if (remaining === 0) resolve();
          };
          for (const idx of missedIndices) {
            const key = keys[idx]!;
            const req = objStore.get(key);
            req.onsuccess = () => {
              const entry = req.result as Entry | undefined;
              if (entry && entry.result) {
                remember(key, entry.result);
                out[idx] = entry.result;
                if (now - entry.used > TOUCH_INTERVAL_MS) {
                  queueWrite({ ...entry, used: now });
                }
              }
              done();
            };
            req.onerror = (e) => {
              silenceError(e);
              done();
            };
          }
        } catch {
          resolve();
        }
      });
      return out;
    },

    async set(key, result) {
      remember(key, result);
      queueWrite({ key, result, chars: result.code.length, used: Date.now() });
    },

    async flush() {
      if (inflightFlush) await inflightFlush;
      if (pendingWrites.size > 0) {
        inflightFlush = flushBatch().finally(() => {
          inflightFlush = null;
        });
        await inflightFlush;
      }
    },
  };
}

let shared: TransformStore | undefined;

export function getSharedTransformStore(): TransformStore {
  return (shared ??= openStore());
}

/**
 * `transform` for a request, from the store when this version has compiled the
 * same request before. The store only ever saves time: one that is missing,
 * full or failing leaves the answer to `transform`, and a failed compile is
 * never kept.
 */
export async function cachedTransform(
  data: ITransformData,
  transform: (data: ITransformData) => Promise<BabelTransformResult>,
  ...rest: [store?: TransformStore | undefined]
): Promise<BabelTransformResult> {
  const store = rest.length > 0 ? rest[0] : getSharedTransformStore();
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
