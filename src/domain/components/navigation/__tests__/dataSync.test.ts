import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runSelectiveDataSync } from '../dataSync';
import {
  createInMemoryPersistentAdapter,
  getPersistentEntry,
  LONG_CACHE_TTL_MS,
  setPersistentCacheAdapterForTests,
  setPersistentEntry
} from '../../../../lib/persistentCache';
import {
  getRemainingSyncCooldownMs,
  SCRAPER_STATUS_STORAGE_PREFIX
} from '../../../../lib/syncCooldown';
import { clearAllSessionCaches } from '../../../../lib/sessionCache';
import { batchesByUserCache, coldBatchesByIdCache } from '../../../../features/batches/api/batchesStore';
import * as batchesCrud from '../../../../features/batches/api/batchesCrud';
import * as membersCrud from '../../../../features/batches/api/membersCrud';
import * as recognitionsApi from '../../../../features/recognitions/api';
import type { Batch } from '../../../../types';

vi.mock('../../../../features/batches/api/batchesCrud', () => ({
  getAllBatches: vi.fn()
}));

vi.mock('../../../../features/batches/api/membersCrud', () => ({
  evictBatchMembersFromCache: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('../../../../features/recognitions/api', () => ({
  getAllRecognitionTypes: vi.fn(),
  clearColdRecognitionTypeCaches: vi.fn().mockResolvedValue(undefined)
}));

describe('runSelectiveDataSync', () => {
  const uid = 'uid-sync-1';

  beforeEach(() => {
    vi.clearAllMocks();
    clearAllSessionCaches();
    window.localStorage.clear();
    setPersistentCacheAdapterForTests(createInMemoryPersistentAdapter());
  });

  afterEach(() => {
    setPersistentCacheAdapterForTests(null);
  });

  it('refreshes catalogs with forceRefresh, prunes deleted batch caches, preserves surviving history and templates, clears scraper status, and records cooldown', async () => {
    const survivingBatch: Batch = {
      id: 101,
      region_id: 1,
      district_id: 10,
      group_id: 100,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-02T00:00:00.000Z',
      user_id: uid
    };
    const deletedBatch: Batch = {
      id: 102,
      region_id: 1,
      district_id: 10,
      group_id: 100,
      created_at: '2025-01-01T00:00:00.000Z',
      user_id: uid
    };

    batchesByUserCache.set(uid, [survivingBatch, deletedBatch]);
    coldBatchesByIdCache.set(102, deletedBatch);
    await setPersistentEntry(`batch:${uid}:101`, uid, { batch: survivingBatch });
    await setPersistentEntry(`batch:${uid}:102`, uid, { batch: deletedBatch });
    await setPersistentEntry(
      `batch_members:${uid}:101`,
      uid,
      { members: [], legacyDocIds: {}, batchVersion: '2026-01-02T00:00:00.000Z' },
      LONG_CACHE_TTL_MS,
      false
    );
    await setPersistentEntry(
      `recognition_template:${uid}:rec-1`,
      uid,
      { template: { background_url: 'data:image/png;base64,AAA' }, templateVersion: '2026-01-01' },
      LONG_CACHE_TTL_MS,
      false
    );
    window.localStorage.setItem(`${SCRAPER_STATUS_STORAGE_PREFIX}${uid}`, '{"status":"active"}');

    vi.mocked(batchesCrud.getAllBatches).mockResolvedValue([survivingBatch]);
    vi.mocked(recognitionsApi.getAllRecognitionTypes).mockResolvedValue([
      { id: 'rec-1', name: 'Go Solar', created_at: '2026-01-01T00:00:00.000Z' }
    ]);

    const result = await runSelectiveDataSync(uid);

    expect(result).toEqual({ totalBatches: 1, prunedBatchCount: 1 });
    expect(batchesCrud.getAllBatches).toHaveBeenCalledWith(uid, { forceRefresh: true });
    expect(recognitionsApi.getAllRecognitionTypes).toHaveBeenCalledWith(uid, { forceRefresh: true });
    expect(membersCrud.evictBatchMembersFromCache).toHaveBeenCalledWith([102], uid);
    expect(recognitionsApi.clearColdRecognitionTypeCaches).toHaveBeenCalledWith(uid, ['rec-1']);

    // Deleted cold batch key removed; surviving history & Base64 template preserved
    expect(coldBatchesByIdCache.has(102)).toBe(false);
    expect(await getPersistentEntry(`batch:${uid}:102`)).toBeNull();
    expect(await getPersistentEntry(`batch_members:${uid}:101`)).not.toBeNull();
    expect(await getPersistentEntry(`recognition_template:${uid}:rec-1`)).not.toBeNull();

    // Scraper status cleared & cooldown recorded
    expect(window.localStorage.getItem(`${SCRAPER_STATUS_STORAGE_PREFIX}${uid}`)).toBeNull();
    expect(getRemainingSyncCooldownMs(uid)).toBeGreaterThan(0);
  });

  it('does not record cooldown or clear scraper status when catalog refresh fails', async () => {
    window.localStorage.setItem(`${SCRAPER_STATUS_STORAGE_PREFIX}${uid}`, '{"status":"active"}');
    vi.mocked(batchesCrud.getAllBatches).mockRejectedValueOnce(new Error('Offline'));
    vi.mocked(recognitionsApi.getAllRecognitionTypes).mockResolvedValueOnce([]);

    await expect(runSelectiveDataSync(uid)).rejects.toThrow('Offline');

    expect(getRemainingSyncCooldownMs(uid)).toBe(0);
    expect(window.localStorage.getItem(`${SCRAPER_STATUS_STORAGE_PREFIX}${uid}`)).not.toBeNull();
    expect(membersCrud.evictBatchMembersFromCache).not.toHaveBeenCalled();
  });
});
