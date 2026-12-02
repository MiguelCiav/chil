import { doc, getDoc, writeBatch, WriteBatch } from 'firebase/firestore';
import { db, auth } from '../../../lib/firebase';
import { createKeyedSessionCache } from '../../../lib/sessionCache';
import {
  deletePersistentEntries,
  deletePersistentEntry,
  getPersistentEntry,
  setPersistentEntry
} from '../../../lib/persistentCache';
import type { Batch, BatchSummary } from '../types';

export const batchesByUserCache = createKeyedSessionCache<string, Batch[]>();
export const coldBatchesByIdCache = createKeyedSessionCache<number, Batch | null>();

export interface PersistedColdBatchWrapper {
  batch: Batch | null;
}

export function getBatchesPersistentKey(uid: string): string {
  return `batches:${uid}`;
}

export function getColdBatchPersistentKey(uid: string, batchId: number): string {
  return `batch:${uid}:${batchId}`;
}

export function sortBatchesDescending(batches: Batch[]): Batch[] {
  return [...batches].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
}

export function getCachedBatchVersion(batchId: number, userId?: string): string | undefined {
  const targetUid = userId ?? auth.currentUser?.uid ?? '';
  if (targetUid && batchesByUserCache.has(targetUid)) {
    const found = (batchesByUserCache.get(targetUid) ?? []).find((b) => b.id === batchId);
    if (found) {
      return found.updated_at ?? found.created_at;
    }
  }
  for (const batches of batchesByUserCache.values()) {
    const found = batches.find((b) => b.id === batchId);
    if (found) {
      return found.updated_at ?? found.created_at;
    }
  }
  const cold = coldBatchesByIdCache.get(batchId);
  if (cold) {
    return cold.updated_at ?? cold.created_at;
  }
  return undefined;
}

function findCachedBatchById(id: number, userId?: string): Batch | null | undefined {
  const targetUid = userId ?? auth.currentUser?.uid ?? '';
  if (targetUid && batchesByUserCache.has(targetUid)) {
    const list = batchesByUserCache.get(targetUid) ?? [];
    // Treat warm batches:${uid} as authoritative for the active user
    return list.find((b) => b.id === id) ?? null;
  }

  for (const batches of batchesByUserCache.values()) {
    const found = batches.find((b) => b.id === id);
    if (found) {
      return found;
    }
  }
  if (coldBatchesByIdCache.has(id)) {
    return coldBatchesByIdCache.get(id) ?? null;
  }
  return undefined;
}

export async function resolveCachedBatchById(
  id: number,
  userId?: string
): Promise<Batch | null | undefined> {
  const ramHit = findCachedBatchById(id, userId);
  if (ramHit !== undefined) {
    return ramHit;
  }

  const targetUid = userId ?? auth.currentUser?.uid ?? '';
  if (targetUid) {
    const inFlightBatches = batchesByUserCache.getInFlight(targetUid);
    if (inFlightBatches) {
      const list = await inFlightBatches;
      return list.find((b) => b.id === id) ?? null;
    }

    if (!batchesByUserCache.has(targetUid)) {
      const persisted = await getPersistentEntry<Batch[]>(getBatchesPersistentKey(targetUid));
      if (Array.isArray(persisted)) {
        const sorted = sortBatchesDescending(persisted);
        batchesByUserCache.set(targetUid, sorted);
        return sorted.find((b) => b.id === id) ?? null;
      }
    }
  }

  const inFlightCold = coldBatchesByIdCache.getInFlight(id);
  if (inFlightCold) {
    return await inFlightCold;
  }

  if (targetUid) {
    const persistedCold = await getPersistentEntry<PersistedColdBatchWrapper>(
      getColdBatchPersistentKey(targetUid, id)
    );
    if (persistedCold && 'batch' in persistedCold) {
      coldBatchesByIdCache.set(id, persistedCold.batch);
      return persistedCold.batch;
    }
  }

  return undefined;
}

export async function resolveOrFetchBatchById(
  id: number,
  userId?: string
): Promise<Batch | null> {
  const resolved = await resolveCachedBatchById(id, userId);
  if (resolved !== undefined) {
    return resolved;
  }

  return coldBatchesByIdCache.getOrLoad(id, async () => {
    const docRef = doc(db, 'batches', String(id));
    const docSnap = await getDoc(docRef);
    const result = docSnap && docSnap.exists() ? (docSnap.data() as Batch) : null;
    const readerUid = userId ?? auth.currentUser?.uid ?? result?.user_id ?? '';
    if (readerUid) {
      await setPersistentEntry<PersistedColdBatchWrapper>(
        getColdBatchPersistentKey(readerUid, id),
        readerUid,
        { batch: result },
        undefined,
        false
      );
    }
    return result;
  });
}

export async function upsertBatchInCache(batch: Batch, userId?: string): Promise<void> {
  coldBatchesByIdCache.set(batch.id, batch);

  const targetUserId = batch.user_id ?? userId ?? auth.currentUser?.uid ?? '';
  if (targetUserId && batchesByUserCache.has(targetUserId)) {
    const existing = batchesByUserCache.get(targetUserId) ?? [];
    const filtered = existing.filter((b) => b.id !== batch.id);
    const next = sortBatchesDescending([batch, ...filtered]);
    batchesByUserCache.set(targetUserId, next);
    await setPersistentEntry(getBatchesPersistentKey(targetUserId), targetUserId, next);
    await deletePersistentEntry(
      getColdBatchPersistentKey(targetUserId, batch.id),
      targetUserId,
      false
    );
    return;
  }

  const persistedUids: string[] = [];
  for (const [uid, list] of batchesByUserCache.entries()) {
    if (list.some((b) => b.id === batch.id)) {
      const updated = sortBatchesDescending(list.map((b) => (b.id === batch.id ? batch : b)));
      batchesByUserCache.set(uid, updated);
      persistedUids.push(uid);
    }
  }
  for (const uid of persistedUids) {
    const list = batchesByUserCache.get(uid);
    if (list) {
      await setPersistentEntry(getBatchesPersistentKey(uid), uid, list);
      await deletePersistentEntry(getColdBatchPersistentKey(uid, batch.id), uid, false);
    }
  }

  let updatedUserList = false;
  if (targetUserId && persistedUids.length === 0 && !batchesByUserCache.has(targetUserId)) {
    const persisted = await getPersistentEntry<Batch[]>(getBatchesPersistentKey(targetUserId));
    if (Array.isArray(persisted)) {
      const filtered = persisted.filter((b) => b.id !== batch.id);
      const next = sortBatchesDescending([batch, ...filtered]);
      await setPersistentEntry(getBatchesPersistentKey(targetUserId), targetUserId, next);
      await deletePersistentEntry(
        getColdBatchPersistentKey(targetUserId, batch.id),
        targetUserId,
        false
      );
      updatedUserList = true;
    }
  }

  if (targetUserId && !updatedUserList && persistedUids.length === 0) {
    await setPersistentEntry<PersistedColdBatchWrapper>(
      getColdBatchPersistentKey(targetUserId, batch.id),
      targetUserId,
      { batch },
      undefined,
      true
    );
  }
}

export async function patchBatchSummaryInCache(
  batchId: number,
  summary: BatchSummary,
  updatedAt: string,
  userId?: string
): Promise<void> {
  const existing = await resolveCachedBatchById(batchId, userId);
  const targetUserId = existing?.user_id ?? userId ?? auth.currentUser?.uid ?? '';

  if (existing) {
    const patched: Batch = {
      ...existing,
      summary,
      updated_at: updatedAt
    };
    await upsertBatchInCache(patched, targetUserId);
    return;
  }

  // Fallback if only cold cache or unknown batch is held in RAM
  const cold = coldBatchesByIdCache.get(batchId);
  if (cold) {
    const patched: Batch = { ...cold, summary, updated_at: updatedAt };
    coldBatchesByIdCache.set(batchId, patched);
    if (targetUserId) {
      await setPersistentEntry<PersistedColdBatchWrapper>(
        getColdBatchPersistentKey(targetUserId, batchId),
        targetUserId,
        { batch: patched },
        undefined,
        true
      );
    }
  }
}

export async function removeBatchesFromCache(batchIds: number[], userId?: string): Promise<void> {
  if (batchIds.length === 0) {
    return;
  }
  const idSet = new Set(batchIds);
  const targetUserId = userId ?? auth.currentUser?.uid ?? '';
  const coldKeysToDelete: string[] = [];
  for (const id of batchIds) {
    coldBatchesByIdCache.delete(id);
    if (targetUserId) {
      coldKeysToDelete.push(getColdBatchPersistentKey(targetUserId, id));
    }
  }
  if (coldKeysToDelete.length > 0 && targetUserId) {
    await deletePersistentEntries(coldKeysToDelete, targetUserId, false);
  }

  const persistedUids = new Set<string>();
  for (const [uid, list] of batchesByUserCache.entries()) {
    const filtered = list.filter((b) => !idSet.has(b.id));
    if (filtered.length !== list.length) {
      batchesByUserCache.set(uid, filtered);
      persistedUids.add(uid);
    }
  }

  for (const uid of persistedUids) {
    const list = batchesByUserCache.get(uid);
    if (list) {
      await setPersistentEntry(getBatchesPersistentKey(uid), uid, list);
    }
  }

  if (targetUserId && !persistedUids.has(targetUserId) && !batchesByUserCache.has(targetUserId)) {
    const persisted = await getPersistentEntry<Batch[]>(getBatchesPersistentKey(targetUserId));
    if (Array.isArray(persisted)) {
      const filtered = persisted.filter((b) => !idSet.has(b.id));
      if (filtered.length !== persisted.length) {
        await setPersistentEntry(getBatchesPersistentKey(targetUserId), targetUserId, filtered);
      }
    }
  }
}

export async function commitChunkedBatches(
  operations: ((batch: WriteBatch) => void)[],
  chunkSize = 450,
  logContext?: { batchId?: number }
): Promise<void> {
  if (!operations || operations.length === 0) {
    return;
  }
  const safeChunkSize = chunkSize > 0 ? chunkSize : 450;
  const totalChunks = Math.ceil(operations.length / safeChunkSize);

  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
    const startIndex = chunkIndex * safeChunkSize;
    const chunk = operations.slice(startIndex, startIndex + safeChunkSize);
    const batch = writeBatch(db);
    chunk.forEach((op) => op(batch));
    try {
      await batch.commit();
    } catch (error) {
      console.error('[batchesStore] commitChunkedBatches failed', {
        batchId: logContext?.batchId,
        chunkIndex,
        totalChunks,
        operationCount: chunk.length
      });
      throw error;
    }
  }
}
