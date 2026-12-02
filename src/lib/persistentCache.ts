export const PERSISTENT_CACHE_DB_NAME = 'chil_firestore_cache';
export const PERSISTENT_CACHE_STORE_NAME = 'entries';
export const PERSISTENT_CACHE_SCHEMA_VERSION = 1;
export const PERSISTENT_RECORD_VERSION = 2;
export const DEFAULT_PERSISTENT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const LONG_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days for ETag-validated caches
export const CROSS_TAB_SYNC_KEY = 'chil_cache_sync_ping';

export interface PersistentRecord<T = unknown> {
  key: string;
  uid: string;
  version: number;
  cachedAt: number;
  expiresAt: number;
  value: T;
}

export interface PersistentCacheAdapter {
  get: (key: string) => Promise<PersistentRecord | null>;
  getMany: (keys: string[]) => Promise<Map<string, PersistentRecord>>;
  set: (record: PersistentRecord) => Promise<void>;
  setMany: (records: PersistentRecord[]) => Promise<void>;
  delete: (key: string) => Promise<void>;
  deleteMany: (keys: string[]) => Promise<void>;
  deleteByUid: (uid: string) => Promise<void>;
  clear: () => Promise<void>;
}

let customAdapter: PersistentCacheAdapter | null = null;
let idbPromise: Promise<IDBDatabase | null> | null = null;
let hasWarnedPersistentCacheFailure = false;

function warnPersistentCacheFailureOnce(context: string, err?: unknown): void {
  if (hasWarnedPersistentCacheFailure) {
    return;
  }
  hasWarnedPersistentCacheFailure = true;
  console.warn(`[persistentCache] IndexedDB unavailable or failed during ${context}; falling back to network.`, err);
}

export function resetPersistentCacheWarningForTests(): void {
  hasWarnedPersistentCacheFailure = false;
}

function openIndexedDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (idbPromise) {
    return idbPromise;
  }

  idbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(PERSISTENT_CACHE_DB_NAME, PERSISTENT_CACHE_SCHEMA_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(PERSISTENT_CACHE_STORE_NAME)) {
          const store = db.createObjectStore(PERSISTENT_CACHE_STORE_NAME, { keyPath: 'key' });
          store.createIndex('by_uid', 'uid', { unique: false });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          idbPromise = null;
        };
        db.onclose = () => {
          idbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        warnPersistentCacheFailureOnce('open', request.error);
        idbPromise = null;
        resolve(null);
      };
      request.onblocked = () => {
        warnPersistentCacheFailureOnce('open (blocked)');
        idbPromise = null;
        resolve(null);
      };
    } catch (err) {
      warnPersistentCacheFailureOnce('open', err);
      idbPromise = null;
      resolve(null);
    }
  });

  return idbPromise;
}

async function withDb<T>(
  fallback: T,
  operation: (db: IDBDatabase, resetIfSame: () => void) => Promise<T>
): Promise<T> {
  const openedPromise = openIndexedDb();
  const db = await openedPromise;
  if (!db) return fallback;
  const resetIfSame = () => {
    if (idbPromise === openedPromise) {
      idbPromise = null;
    }
  };
  return operation(db, resetIfSame);
}

const indexedDbAdapter: PersistentCacheAdapter = {
  get(key: string): Promise<PersistentRecord | null> {
    return withDb<PersistentRecord | null>(null, (db, resetIfSame) => {
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(PERSISTENT_CACHE_STORE_NAME, 'readonly');
          const req = tx.objectStore(PERSISTENT_CACHE_STORE_NAME).get(key);
          req.onsuccess = () => {
            resolve((req.result as PersistentRecord | undefined) ?? null);
          };
          req.onerror = () => {
            warnPersistentCacheFailureOnce('get', req.error);
            resolve(null);
          };
          tx.onerror = () => {
            warnPersistentCacheFailureOnce('get transaction', tx.error);
            resolve(null);
          };
          tx.onabort = () => resolve(null);
        } catch (err) {
          warnPersistentCacheFailureOnce('get', err);
          resetIfSame();
          resolve(null);
        }
      });
    });
  },

  getMany(keys: string[]): Promise<Map<string, PersistentRecord>> {
    if (keys.length === 0) {
      return Promise.resolve(new Map());
    }
    return withDb<Map<string, PersistentRecord>>(new Map(), (db, resetIfSame) => {
      return new Promise((resolve) => {
        const result = new Map<string, PersistentRecord>();
        try {
          const tx = db.transaction(PERSISTENT_CACHE_STORE_NAME, 'readonly');
          const store = tx.objectStore(PERSISTENT_CACHE_STORE_NAME);
          for (const key of keys) {
            const req = store.get(key);
            req.onsuccess = () => {
              const rec = req.result as PersistentRecord | undefined;
              if (rec) {
                result.set(key, rec);
              }
            };
          }
          tx.oncomplete = () => resolve(result);
          tx.onerror = () => {
            warnPersistentCacheFailureOnce('getMany transaction', tx.error);
            resolve(new Map());
          };
          tx.onabort = () => resolve(new Map());
        } catch (err) {
          warnPersistentCacheFailureOnce('getMany', err);
          resetIfSame();
          resolve(new Map());
        }
      });
    });
  },

  set(record: PersistentRecord): Promise<void> {
    return withDb<void>(undefined, (db, resetIfSame) => {
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(PERSISTENT_CACHE_STORE_NAME, 'readwrite');
          tx.objectStore(PERSISTENT_CACHE_STORE_NAME).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            warnPersistentCacheFailureOnce('set transaction', tx.error);
            resolve();
          };
          tx.onabort = () => resolve();
        } catch (err) {
          warnPersistentCacheFailureOnce('set', err);
          resetIfSame();
          resolve();
        }
      });
    });
  },

  setMany(records: PersistentRecord[]): Promise<void> {
    if (records.length === 0) {
      return Promise.resolve();
    }
    return withDb<void>(undefined, (db, resetIfSame) => {
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(PERSISTENT_CACHE_STORE_NAME, 'readwrite');
          const store = tx.objectStore(PERSISTENT_CACHE_STORE_NAME);
          for (const record of records) {
            store.put(record);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            warnPersistentCacheFailureOnce('setMany transaction', tx.error);
            resolve();
          };
          tx.onabort = () => resolve();
        } catch (err) {
          warnPersistentCacheFailureOnce('setMany', err);
          resetIfSame();
          resolve();
        }
      });
    });
  },

  delete(key: string): Promise<void> {
    return withDb<void>(undefined, (db, resetIfSame) => {
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(PERSISTENT_CACHE_STORE_NAME, 'readwrite');
          tx.objectStore(PERSISTENT_CACHE_STORE_NAME).delete(key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            warnPersistentCacheFailureOnce('delete transaction', tx.error);
            resolve();
          };
          tx.onabort = () => resolve();
        } catch (err) {
          warnPersistentCacheFailureOnce('delete', err);
          resetIfSame();
          resolve();
        }
      });
    });
  },

  deleteMany(keys: string[]): Promise<void> {
    if (keys.length === 0) {
      return Promise.resolve();
    }
    return withDb<void>(undefined, (db, resetIfSame) => {
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(PERSISTENT_CACHE_STORE_NAME, 'readwrite');
          const store = tx.objectStore(PERSISTENT_CACHE_STORE_NAME);
          for (const key of keys) {
            store.delete(key);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            warnPersistentCacheFailureOnce('deleteMany transaction', tx.error);
            resolve();
          };
          tx.onabort = () => resolve();
        } catch (err) {
          warnPersistentCacheFailureOnce('deleteMany', err);
          resetIfSame();
          resolve();
        }
      });
    });
  },

  deleteByUid(uid: string): Promise<void> {
    return withDb<void>(undefined, (db, resetIfSame) => {
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(PERSISTENT_CACHE_STORE_NAME, 'readwrite');
          const store = tx.objectStore(PERSISTENT_CACHE_STORE_NAME);
          const index = store.index('by_uid');
          const cursorReq = index.openKeyCursor(IDBKeyRange.only(uid));
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor) {
              store.delete(cursor.primaryKey);
              cursor.continue();
            }
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            warnPersistentCacheFailureOnce('deleteByUid transaction', tx.error);
            resolve();
          };
          tx.onabort = () => resolve();
        } catch (err) {
          warnPersistentCacheFailureOnce('deleteByUid', err);
          resetIfSame();
          resolve();
        }
      });
    });
  },

  clear(): Promise<void> {
    return withDb<void>(undefined, (db, resetIfSame) => {
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(PERSISTENT_CACHE_STORE_NAME, 'readwrite');
          tx.objectStore(PERSISTENT_CACHE_STORE_NAME).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            warnPersistentCacheFailureOnce('clear transaction', tx.error);
            resolve();
          };
          tx.onabort = () => resolve();
        } catch (err) {
          warnPersistentCacheFailureOnce('clear', err);
          resetIfSame();
          resolve();
        }
      });
    });
  }
};

function getAdapter(): PersistentCacheAdapter {
  return customAdapter ?? indexedDbAdapter;
}

export function setPersistentCacheAdapterForTests(adapter: PersistentCacheAdapter | null): void {
  customAdapter = adapter;
}

export function createInMemoryPersistentAdapter(): PersistentCacheAdapter {
  const map = new Map<string, PersistentRecord>();
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async getMany(keys) {
      const result = new Map<string, PersistentRecord>();
      for (const key of keys) {
        const rec = map.get(key);
        if (rec) {
          result.set(key, rec);
        }
      }
      return result;
    },
    async set(record) {
      map.set(record.key, record);
    },
    async setMany(records) {
      for (const record of records) {
        map.set(record.key, record);
      }
    },
    async delete(key) {
      map.delete(key);
    },
    async deleteMany(keys) {
      for (const key of keys) {
        map.delete(key);
      }
    },
    async deleteByUid(uid) {
      for (const [k, rec] of map.entries()) {
        if (rec.uid === uid) {
          map.delete(k);
        }
      }
    },
    async clear() {
      map.clear();
    }
  };
}

export function notifyCrossTabCacheUpdate(uid: string): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(
      CROSS_TAB_SYNC_KEY,
      JSON.stringify({ uid, ts: Date.now(), nonce: Math.random() })
    );
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

export function registerCrossTabCacheListener(onExternalChange: (uid: string) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== CROSS_TAB_SYNC_KEY || !event.newValue) {
      return;
    }
    try {
      const parsed = JSON.parse(event.newValue) as { uid?: string };
      onExternalChange(parsed.uid ?? '');
    } catch {
      onExternalChange('');
    }
  };

  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener('storage', handleStorage);
  };
}

export function clearBrowserStorageByPrefix(prefix: string): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(prefix)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

export async function getPersistentEntry<T>(key: string): Promise<T | null> {
  try {
    const record = await getAdapter().get(key);
    if (!record) {
      return null;
    }
    if (record.version !== PERSISTENT_RECORD_VERSION || record.expiresAt <= Date.now()) {
      await getAdapter().delete(key);
      return null;
    }
    return record.value as T;
  } catch (err) {
    warnPersistentCacheFailureOnce('getPersistentEntry', err);
    return null;
  }
}

export async function getPersistentEntries<T>(keys: string[]): Promise<Map<string, T>> {
  const result = new Map<string, T>();
  if (keys.length === 0) {
    return result;
  }
  try {
    const uniqueKeys = Array.from(new Set(keys));
    const records = await getAdapter().getMany(uniqueKeys);
    const now = Date.now();
    const expiredOrStaleKeys: string[] = [];

    for (const [key, record] of records.entries()) {
      if (record.version !== PERSISTENT_RECORD_VERSION || record.expiresAt <= now) {
        expiredOrStaleKeys.push(key);
      } else {
        result.set(key, record.value as T);
      }
    }

    if (expiredOrStaleKeys.length > 0) {
      await getAdapter().deleteMany(expiredOrStaleKeys);
    }
    return result;
  } catch (err) {
    warnPersistentCacheFailureOnce('getPersistentEntries', err);
    return result;
  }
}

export async function setPersistentEntry<T>(
  key: string,
  uid: string,
  value: T,
  ttlMs: number = DEFAULT_PERSISTENT_TTL_MS,
  notifyTabs = true
): Promise<void> {
  if (!uid) {
    return;
  }
  const now = Date.now();
  const record: PersistentRecord<T> = {
    key,
    uid,
    version: PERSISTENT_RECORD_VERSION,
    cachedAt: now,
    expiresAt: now + ttlMs,
    value
  };
  try {
    await getAdapter().set(record);
    if (notifyTabs) {
      notifyCrossTabCacheUpdate(uid);
    }
  } catch (err) {
    warnPersistentCacheFailureOnce('setPersistentEntry', err);
  }
}

export async function setPersistentEntries<T>(
  entries: ReadonlyArray<{ key: string; uid: string; value: T }>,
  ttlMs: number = DEFAULT_PERSISTENT_TTL_MS,
  notifyTabs = false
): Promise<void> {
  const validEntries = entries.filter((entry) => Boolean(entry.uid));
  if (validEntries.length === 0) {
    return;
  }
  const now = Date.now();
  const records: PersistentRecord<T>[] = validEntries.map((entry) => ({
    key: entry.key,
    uid: entry.uid,
    version: PERSISTENT_RECORD_VERSION,
    cachedAt: now,
    expiresAt: now + ttlMs,
    value: entry.value
  }));
  try {
    await getAdapter().setMany(records);
    if (notifyTabs) {
      const uids = new Set(validEntries.map((e) => e.uid));
      for (const uid of uids) {
        notifyCrossTabCacheUpdate(uid);
      }
    }
  } catch (err) {
    warnPersistentCacheFailureOnce('setPersistentEntries', err);
  }
}

export async function deletePersistentEntry(key: string, uid = '', notifyTabs = true): Promise<void> {
  try {
    await getAdapter().delete(key);
    if (notifyTabs) {
      notifyCrossTabCacheUpdate(uid);
    }
  } catch (err) {
    warnPersistentCacheFailureOnce('deletePersistentEntry', err);
  }
}

export async function deletePersistentEntries(
  keys: string[],
  uid = '',
  notifyTabs = false
): Promise<void> {
  if (keys.length === 0) {
    return;
  }
  try {
    await getAdapter().deleteMany(keys);
    if (notifyTabs) {
      notifyCrossTabCacheUpdate(uid);
    }
  } catch (err) {
    warnPersistentCacheFailureOnce('deletePersistentEntries', err);
  }
}

export async function clearPersistentCacheForUid(uid: string): Promise<void> {
  if (!uid) return;
  try {
    await getAdapter().deleteByUid(uid);
    notifyCrossTabCacheUpdate(uid);
  } catch (err) {
    warnPersistentCacheFailureOnce('clearPersistentCacheForUid', err);
  }
}

export async function clearAllPersistentCache(): Promise<void> {
  try {
    await getAdapter().clear();
    notifyCrossTabCacheUpdate('*');
  } catch (err) {
    warnPersistentCacheFailureOnce('clearAllPersistentCache', err);
  }
}
