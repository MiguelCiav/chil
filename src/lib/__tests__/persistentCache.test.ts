import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getPersistentEntry,
  getPersistentEntries,
  setPersistentEntry,
  setPersistentEntries,
  deletePersistentEntry,
  deletePersistentEntries,
  clearPersistentCacheForUid,
  clearAllPersistentCache,
  createInMemoryPersistentAdapter,
  setPersistentCacheAdapterForTests,
  resetPersistentCacheWarningForTests,
  registerCrossTabCacheListener,
  clearBrowserStorageByPrefix,
  CROSS_TAB_SYNC_KEY,
  PERSISTENT_CACHE_SCHEMA_VERSION,
  PERSISTENT_RECORD_VERSION,
  type PersistentCacheAdapter
} from '../persistentCache';

describe('persistentCache', () => {
  let adapter: PersistentCacheAdapter;

  beforeEach(() => {
    adapter = createInMemoryPersistentAdapter();
    setPersistentCacheAdapterForTests(adapter);
    resetPersistentCacheWarningForTests();
  });

  afterEach(() => {
    setPersistentCacheAdapterForTests(null);
    vi.restoreAllMocks();
  });

  it('stores and retrieves valid entries within TTL using PERSISTENT_RECORD_VERSION', async () => {
    await setPersistentEntry('batches:uid-1', 'uid-1', [{ id: 101 }], 60_000);
    const raw = await adapter.get('batches:uid-1');
    expect(raw?.version).toBe(PERSISTENT_RECORD_VERSION);
    expect(PERSISTENT_CACHE_SCHEMA_VERSION).toBe(1);
    expect(PERSISTENT_RECORD_VERSION).toBe(2);

    const result = await getPersistentEntry<Array<{ id: number }>>('batches:uid-1');
    expect(result).toEqual([{ id: 101 }]);
  });

  it('skips persistence when uid is empty', async () => {
    await setPersistentEntry('batches:', '', [{ id: 101 }]);
    await setPersistentEntries([{ key: 'batch_members::1', uid: '', value: [] }]);
    expect(await adapter.get('batches:')).toBeNull();
    expect(await adapter.get('batch_members::1')).toBeNull();
  });

  it('returns null and evicts expired entries', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await setPersistentEntry('batches:uid-1', 'uid-1', [{ id: 101 }], 1_000);

    nowSpy.mockReturnValue(1_001_500);
    const expired = await getPersistentEntry('batches:uid-1');
    expect(expired).toBeNull();
    expect(await adapter.get('batches:uid-1')).toBeNull();
  });

  it('returns null and evicts entries with mismatched record version (e.g. v1 records)', async () => {
    await adapter.set({
      key: 'batches:uid-1',
      uid: 'uid-1',
      version: 1,
      cachedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      value: [{ id: 101 }]
    });

    const result = await getPersistentEntry('batches:uid-1');
    expect(result).toBeNull();
    expect(await adapter.get('batches:uid-1')).toBeNull();
  });

  it('supports bulk setPersistentEntries, getPersistentEntries, and deletePersistentEntries', async () => {
    const now = Date.now();
    await setPersistentEntries(
      [
        { key: 'batch_members:uid-1:10', uid: 'uid-1', value: [{ id: 1 }] },
        { key: 'batch_members:uid-1:20', uid: 'uid-1', value: [{ id: 2 }] }
      ],
      60_000,
      false
    );
    await adapter.set({
      key: 'batch_members:uid-1:30',
      uid: 'uid-1',
      version: 1, // stale v1 record
      cachedAt: now,
      expiresAt: now + 60_000,
      value: [{ id: 3 }]
    });

    const found = await getPersistentEntries<Array<{ id: number }>>([
      'batch_members:uid-1:10',
      'batch_members:uid-1:20',
      'batch_members:uid-1:30',
      'batch_members:uid-1:40'
    ]);

    expect(found.size).toBe(2);
    expect(found.get('batch_members:uid-1:10')).toEqual([{ id: 1 }]);
    expect(found.get('batch_members:uid-1:20')).toEqual([{ id: 2 }]);
    expect(await adapter.get('batch_members:uid-1:30')).toBeNull();

    await deletePersistentEntries(['batch_members:uid-1:10', 'batch_members:uid-1:20'], 'uid-1');
    expect(await adapter.get('batch_members:uid-1:10')).toBeNull();
    expect(await adapter.get('batch_members:uid-1:20')).toBeNull();
  });

  it('clears entries scoped to a specific UID without affecting other UIDs', async () => {
    await setPersistentEntry('batches:uid-1', 'uid-1', [1]);
    await setPersistentEntry('members:uid-1', 'uid-1', [2]);
    await setPersistentEntry('batches:uid-2', 'uid-2', [3]);

    await clearPersistentCacheForUid('uid-1');

    expect(await getPersistentEntry('batches:uid-1')).toBeNull();
    expect(await getPersistentEntry('members:uid-1')).toBeNull();
    expect(await getPersistentEntry('batches:uid-2')).toEqual([3]);

    await deletePersistentEntry('batches:uid-2', 'uid-2');
    expect(await getPersistentEntry('batches:uid-2')).toBeNull();

    await setPersistentEntry('batches:uid-3', 'uid-3', [4]);
    await clearAllPersistentCache();
    expect(await getPersistentEntry('batches:uid-3')).toBeNull();
  });

  it('degrades gracefully and rate-limits warning logs once per session when adapter throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failingAdapter: PersistentCacheAdapter = {
      get: vi.fn().mockRejectedValue(new Error('QuotaExceededError')),
      getMany: vi.fn().mockRejectedValue(new Error('QuotaExceededError')),
      set: vi.fn().mockRejectedValue(new Error('QuotaExceededError')),
      setMany: vi.fn().mockRejectedValue(new Error('QuotaExceededError')),
      delete: vi.fn().mockRejectedValue(new Error('Storage blocked')),
      deleteMany: vi.fn().mockRejectedValue(new Error('Storage blocked')),
      deleteByUid: vi.fn().mockRejectedValue(new Error('Storage blocked')),
      clear: vi.fn().mockRejectedValue(new Error('Storage blocked'))
    };
    setPersistentCacheAdapterForTests(failingAdapter);

    await expect(setPersistentEntry('k', 'u', { ok: true })).resolves.toBeUndefined();
    await expect(setPersistentEntries([{ key: 'k', uid: 'u', value: 1 }])).resolves.toBeUndefined();
    await expect(getPersistentEntry('k')).resolves.toBeNull();
    await expect(getPersistentEntries(['k'])).resolves.toEqual(new Map());
    await expect(deletePersistentEntries(['k'], 'u')).resolves.toBeUndefined();
    await expect(clearPersistentCacheForUid('u')).resolves.toBeUndefined();
    await expect(clearAllPersistentCache()).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('notifies cross-tab listener on storage event and clears prefixed localStorage keys', () => {
    const onExternalChange = vi.fn();
    const unsubscribe = registerCrossTabCacheListener(onExternalChange);

    window.dispatchEvent(
      new StorageEvent('storage', {
        key: CROSS_TAB_SYNC_KEY,
        newValue: JSON.stringify({ uid: 'uid-99', ts: Date.now() })
      })
    );
    expect(onExternalChange).toHaveBeenCalledWith('uid-99');

    unsubscribe();
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: CROSS_TAB_SYNC_KEY,
        newValue: JSON.stringify({ uid: 'uid-100', ts: Date.now() })
      })
    );
    expect(onExternalChange).toHaveBeenCalledTimes(1);

    window.localStorage.setItem('chil_scraper_status_uid1', '{"connected":true}');
    window.localStorage.setItem('chil_sidebar_collapsed', 'true');
    clearBrowserStorageByPrefix('chil_scraper_status_');
    expect(window.localStorage.getItem('chil_scraper_status_uid1')).toBeNull();
    expect(window.localStorage.getItem('chil_sidebar_collapsed')).toBe('true');
  });
});
