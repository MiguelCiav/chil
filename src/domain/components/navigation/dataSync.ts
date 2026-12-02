import {
  deletePersistentEntries,
  getPersistentEntry,
  notifyCrossTabCacheUpdate
} from '../../../lib/persistentCache';
import {
  recordManualSyncTimestamp,
  SCRAPER_STATUS_STORAGE_PREFIX
} from '../../../lib/syncCooldown';
import {
  batchesByUserCache,
  coldBatchesByIdCache,
  getBatchesPersistentKey,
  getColdBatchPersistentKey
} from '../../../features/batches/api/batchesStore';
import { getAllBatches } from '../../../features/batches/api/batchesCrud';
import { evictBatchMembersFromCache } from '../../../features/batches/api/membersCrud';
import {
  clearColdRecognitionTypeCaches,
  getAllRecognitionTypes
} from '../../../features/recognitions/api';
import type { Batch } from '../../../types';
import type { RecognitionType } from '../../../features/recognitions/types';

export interface SelectiveDataSyncResult {
  totalBatches: number;
  prunedBatchCount: number;
}

/**
 * App-shell cross-feature selective data synchronization.
 * Refreshes `batches` and `recognition_types` catalogs directly from Firestore,
 * prunes deleted batch caches and cold lookup keys while keeping unchanged historical
 * `batch_members` and Base64 `recognition_templates` intact for ETag pull-validation.
 */
export async function runSelectiveDataSync(uid: string): Promise<SelectiveDataSyncResult> {
  if (!uid) {
    return { totalBatches: 0, prunedBatchCount: 0 };
  }

  // Snapshot known cached batch and recognition IDs before refreshing catalogs
  const previousBatchIds = new Set<number>();
  const ramBatches = batchesByUserCache.get(uid);
  const cachedBatches =
    ramBatches ?? (await getPersistentEntry<Batch[]>(getBatchesPersistentKey(uid))) ?? [];
  for (const batch of cachedBatches) {
    previousBatchIds.add(batch.id);
  }
  for (const [coldId, coldBatch] of coldBatchesByIdCache.entries()) {
    if (!coldBatch || !coldBatch.user_id || coldBatch.user_id === uid) {
      previousBatchIds.add(coldId);
    }
  }

  const cachedRecognitions =
    (await getPersistentEntry<RecognitionType[]>(`recognition_types:${uid}`)) ?? [];
  const knownRecognitionIds = new Set<string>(cachedRecognitions.map((r) => r.id));

  // Force-refresh both lightweight catalogs from Firestore
  const [freshBatches, freshRecognitions] = await Promise.all([
    getAllBatches(uid, { forceRefresh: true }),
    getAllRecognitionTypes(uid, { forceRefresh: true })
  ]);

  const freshBatchIdSet = new Set<number>(freshBatches.map((batch) => batch.id));
  const deletedBatchIds = Array.from(previousBatchIds).filter((id) => !freshBatchIdSet.has(id));

  for (const rec of freshRecognitions) {
    knownRecognitionIds.add(rec.id);
  }

  // Prune deleted batch member caches & cold single-batch lookup keys
  if (deletedBatchIds.length > 0) {
    await evictBatchMembersFromCache(deletedBatchIds, uid);
    const coldBatchKeys: string[] = [];
    for (const id of deletedBatchIds) {
      coldBatchesByIdCache.delete(id);
      coldBatchKeys.push(getColdBatchPersistentKey(uid, id));
    }
    await deletePersistentEntries(coldBatchKeys, uid, false);
  }

  // Clear cold single-recognition lookup keys while preserving Base64 templates
  await clearColdRecognitionTypeCaches(uid, Array.from(knownRecognitionIds));

  // Clear scraper status cache for this UID
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(`${SCRAPER_STATUS_STORAGE_PREFIX}${uid}`);
    } catch {
      // Ignore storage errors
    }
  }

  notifyCrossTabCacheUpdate(uid);
  recordManualSyncTimestamp(uid);

  return {
    totalBatches: freshBatches.length,
    prunedBatchCount: deletedBatchIds.length
  };
}
