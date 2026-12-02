import {
  collection,
  doc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  WriteBatch,
  type UpdateData
} from 'firebase/firestore';
import { db, auth } from '../../../lib/firebase';
import {
  deletePersistentEntry,
  getPersistentEntry,
  setPersistentEntry
} from '../../../lib/persistentCache';
import type { Batch, BatchCodeMode, BatchCreationParams, ScoutMember } from '../types';
import { inferBatchCodeMode } from '../utils/codeGenerator';
import { deduplicateMergedMembers } from '../utils/memberMerge';
import { deriveBatchSummary } from '../utils/batchTerritorial';
import { getBundledHierarchyData } from './hierarchyApi';
import {
  batchesByUserCache,
  commitChunkedBatches,
  getBatchesPersistentKey,
  removeBatchesFromCache,
  resolveOrFetchBatchById,
  sortBatchesDescending,
  upsertBatchInCache
} from './batchesStore';
import {
  evictBatchMembersFromCache,
  getMemberDocId,
  getMembersByBatchId,
  sanitizeMemberForSave,
  seedBatchMembersCache
} from './membersCrud';

export { commitChunkedBatches };

const cleanedRetiredMembersUids = new Set<string>();

async function cleanupRetiredLegacyMembersKeyOnce(uid: string): Promise<void> {
  if (!uid || cleanedRetiredMembersUids.has(uid)) {
    return;
  }
  cleanedRetiredMembersUids.add(uid);
  await deletePersistentEntry(`members:${uid}`, uid, false);
}

export function generateSecureBatchId(): number {
  const MIN_BATCH_ID = 100_000_000;
  const RANGE = 900_000_000; // 100_000_000 to 999_999_999
  const array = new Uint32Array(1);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(array);
    return (array[0] % RANGE) + MIN_BATCH_ID;
  }
  return (Date.now() % RANGE) + MIN_BATCH_ID;
}

export function buildBatchQueryForUser(userId: string) {
  return query(collection(db, 'batches'), where('user_id', '==', userId));
}

function buildBatchRecord(
  numericId: number,
  params: BatchCreationParams,
  userId?: string,
  membersForSummary: ScoutMember[] = []
): Batch {
  const targetUserId = params.user_id ?? userId ?? auth.currentUser?.uid ?? '';
  const regionId =
    typeof params.region_id === 'number' && !Number.isNaN(params.region_id) ? params.region_id : 0;
  const districtId =
    typeof params.district_id === 'number' && !Number.isNaN(params.district_id)
      ? params.district_id
      : 0;
  const groupId =
    typeof params.group_id === 'number' && !Number.isNaN(params.group_id) ? params.group_id : 0;
  const nowIso = new Date().toISOString();

  const baseBatch: Batch = {
    id: numericId,
    comment: params.comment || '',
    region_id: regionId,
    district_id: districtId,
    group_id: groupId,
    unit_scope: params.unit_scope ?? 'mixed',
    recognition_type: params.recognition_type,
    recognition_duration: params.recognition_duration ?? '',
    ...(params.code_mode ? { code_mode: params.code_mode } : {}),
    created_at: nowIso,
    updated_at: nowIso,
    ...(targetUserId ? { user_id: targetUserId } : {})
  };

  return {
    ...baseBatch,
    summary: deriveBatchSummary(membersForSummary, baseBatch, getBundledHierarchyData())
  };
}

export async function createBatch(params: BatchCreationParams, userId?: string): Promise<Batch> {
  const numericId = generateSecureBatchId();
  const newBatch = buildBatchRecord(numericId, params, userId, []);
  const targetUserId = newBatch.user_id ?? userId;

  await setDoc(doc(db, 'batches', String(numericId)), newBatch);
  await upsertBatchInCache(newBatch, targetUserId);
  await seedBatchMembersCache(numericId, [], targetUserId, newBatch.updated_at, false);
  return newBatch;
}

export async function createBatchWithMembers(
  params: BatchCreationParams,
  members: ScoutMember[],
  userId?: string,
  chunkSize = 450
): Promise<{ batch: Batch; members: ScoutMember[] }> {
  const numericId = generateSecureBatchId();
  const targetUserId = params.user_id ?? userId ?? auth.currentUser?.uid ?? '';

  const sanitizedMembers = members.map((member) =>
    sanitizeMemberForSave(
      {
        ...member,
        batch_id: numericId
      },
      targetUserId
    )
  );

  const newBatch = buildBatchRecord(numericId, params, targetUserId, sanitizedMembers);

  const operations: ((batchOp: WriteBatch) => void)[] = [];
  for (const sanitized of sanitizedMembers) {
    const memberRef = doc(db, 'scout_members', getMemberDocId(sanitized));
    operations.push((batchOp) => batchOp.set(memberRef, sanitized));
  }
  // Place batches/{id} last so >450 op commits publish the batch only in the final chunk
  const batchDocRef = doc(db, 'batches', String(numericId));
  operations.push((batchOp) => batchOp.set(batchDocRef, newBatch));

  try {
    await commitChunkedBatches(operations, chunkSize, { batchId: numericId });
  } catch (err) {
    await evictBatchMembersFromCache([numericId], targetUserId);
    throw err;
  }

  await upsertBatchInCache(newBatch, targetUserId);
  await seedBatchMembersCache(numericId, sanitizedMembers, targetUserId, newBatch.updated_at, true);

  return { batch: newBatch, members: sanitizedMembers };
}

export async function updateBatch(
  id: number,
  params: BatchCreationParams,
  userId?: string
): Promise<Batch> {
  const batchRef = doc(db, 'batches', String(id));
  const existingData = await resolveOrFetchBatchById(id, userId ?? params.user_id);
  const targetUserId =
    params.user_id ?? userId ?? existingData?.user_id ?? auth.currentUser?.uid ?? '';
  const regionId =
    typeof params.region_id === 'number' && !Number.isNaN(params.region_id)
      ? params.region_id
      : (existingData?.region_id ?? 0);
  const districtId =
    typeof params.district_id === 'number' && !Number.isNaN(params.district_id)
      ? params.district_id
      : (existingData?.district_id ?? 0);
  const groupId =
    typeof params.group_id === 'number' && !Number.isNaN(params.group_id)
      ? params.group_id
      : (existingData?.group_id ?? 0);
  const resolvedCodeMode = params.code_mode ?? existingData?.code_mode;
  const updatedAt = new Date().toISOString();

  const updatedBatchBase: Batch = {
    id,
    comment: params.comment ?? existingData?.comment ?? '',
    region_id: regionId,
    district_id: districtId,
    group_id: groupId,
    unit_scope: params.unit_scope ?? existingData?.unit_scope ?? 'mixed',
    recognition_type: params.recognition_type ?? existingData?.recognition_type,
    recognition_duration: params.recognition_duration ?? existingData?.recognition_duration ?? '',
    ...(resolvedCodeMode ? { code_mode: resolvedCodeMode } : {}),
    created_at: existingData ? existingData.created_at : updatedAt,
    updated_at: updatedAt,
    ...(targetUserId ? { user_id: targetUserId } : {})
  };

  const territoryChanged =
    !existingData ||
    regionId !== existingData.region_id ||
    districtId !== existingData.district_id ||
    groupId !== existingData.group_id;

  let nextSummary = existingData?.summary;
  if (territoryChanged && existingData) {
    const batchMembers = await getMembersByBatchId(id, targetUserId);
    nextSummary = deriveBatchSummary(batchMembers, updatedBatchBase, getBundledHierarchyData());
  }

  const updatePayload: UpdateData<Batch> = {
    comment: updatedBatchBase.comment,
    region_id: updatedBatchBase.region_id,
    district_id: updatedBatchBase.district_id,
    group_id: updatedBatchBase.group_id,
    unit_scope: updatedBatchBase.unit_scope,
    recognition_duration: updatedBatchBase.recognition_duration,
    updated_at: updatedAt
  };
  if (updatedBatchBase.recognition_type !== undefined) {
    updatePayload.recognition_type = updatedBatchBase.recognition_type;
  }
  if (resolvedCodeMode) {
    updatePayload.code_mode = resolvedCodeMode;
  }
  if (targetUserId) {
    updatePayload.user_id = targetUserId;
  }
  if (nextSummary) {
    updatePayload.summary = nextSummary;
  }

  await updateDoc(batchRef, updatePayload);

  const finalBatch: Batch = {
    ...updatedBatchBase,
    ...(nextSummary ? { summary: nextSummary } : {})
  };
  await upsertBatchInCache(finalBatch, targetUserId);
  return finalBatch;
}

export async function deleteBatch(batchId: number, userId?: string): Promise<void> {
  const operations: ((batch: WriteBatch) => void)[] = [];

  // Query Firestore directly so rare destructive deletes cannot orphan members added on other devices
  const membersQuery = query(collection(db, 'scout_members'), where('batch_id', '==', batchId));
  const membersSnapshot = await getDocs(membersQuery);

  if (Array.isArray(membersSnapshot?.docs)) {
    membersSnapshot.docs.forEach((docSnapshot) => {
      operations.push((batchOp) => batchOp.delete(docSnapshot.ref));
    });
  } else if (typeof membersSnapshot?.forEach === 'function') {
    membersSnapshot.forEach((docSnapshot) => {
      operations.push((batchOp) => batchOp.delete(docSnapshot.ref));
    });
  }

  const batchDocRef = doc(db, 'batches', String(batchId));
  operations.push((batchOp) => batchOp.delete(batchDocRef));

  await commitChunkedBatches(operations, 450, { batchId });
  await removeBatchesFromCache([batchId], userId);
  await evictBatchMembersFromCache([batchId], userId);
}

export interface GetAllBatchesOptions {
  forceRefresh?: boolean;
}

function extractBatchesFromSnapshot(
  querySnapshot: Awaited<ReturnType<typeof getDocs>> | undefined
): Batch[] {
  const batches: Batch[] = [];
  if (Array.isArray(querySnapshot?.docs)) {
    querySnapshot.docs.forEach((docSnapshot) => {
      batches.push(docSnapshot.data() as Batch);
    });
  } else if (typeof querySnapshot?.forEach === 'function') {
    querySnapshot.forEach((docSnapshot) => {
      batches.push(docSnapshot.data() as Batch);
    });
  }
  return batches;
}

export async function getAllBatches(
  userId?: string,
  options?: GetAllBatchesOptions
): Promise<Batch[]> {
  const targetUserId = userId ?? auth.currentUser?.uid ?? '';
  if (!targetUserId) {
    return [];
  }

  void cleanupRetiredLegacyMembersKeyOnce(targetUserId);

  if (options?.forceRefresh) {
    batchesByUserCache.delete(targetUserId);
    return batchesByUserCache.getOrLoad(targetUserId, async () => {
      const q = buildBatchQueryForUser(targetUserId);
      const querySnapshot = await getDocs(q);
      const sorted = sortBatchesDescending(extractBatchesFromSnapshot(querySnapshot));
      await setPersistentEntry(
        getBatchesPersistentKey(targetUserId),
        targetUserId,
        sorted,
        undefined,
        false
      );
      return sorted;
    });
  }

  return batchesByUserCache.getOrLoad(targetUserId, async () => {
    const persisted = await getPersistentEntry<Batch[]>(getBatchesPersistentKey(targetUserId));
    if (Array.isArray(persisted)) {
      return sortBatchesDescending(persisted);
    }

    const q = buildBatchQueryForUser(targetUserId);
    const querySnapshot = await getDocs(q);
    const sorted = sortBatchesDescending(extractBatchesFromSnapshot(querySnapshot));
    await setPersistentEntry(
      getBatchesPersistentKey(targetUserId),
      targetUserId,
      sorted,
      undefined,
      false
    );
    return sorted;
  });
}

export async function getBatchById(id: number): Promise<Batch | null> {
  return resolveOrFetchBatchById(id);
}

export interface MergeBatchesParams {
  batchIds: number[];
  newComment?: string;
  user_id?: string;
}

function computeLatestBatchTimestamp(existingBatches: Batch[]): string {
  const timestamps = existingBatches.map((b) => new Date(b.created_at).getTime());
  const validTimestamps = timestamps.filter((t) => !Number.isNaN(t));
  if (validTimestamps.length === 0) {
    return new Date().toISOString();
  }
  return new Date(Math.max(...validTimestamps)).toISOString();
}

function buildMergedBatchRecord(
  existingBatches: Batch[],
  params: MergeBatchesParams,
  mergedCodeMode: BatchCodeMode,
  userId?: string
): { mergedBatch: Batch; targetUserId: string } {
  const first = existingBatches[0];
  const allSameRegion = existingBatches.every((b) => b.region_id === first.region_id);
  const allSameDistrict = existingBatches.every((b) => b.district_id === first.district_id);
  const allSameGroup = existingBatches.every((b) => b.group_id === first.group_id);
  const allSameType = existingBatches.every((b) => b.recognition_type === first.recognition_type);
  const allSameUnit = existingBatches.every((b) => b.unit_scope === first.unit_scope);
  const allSameDuration = existingBatches.every(
    (b) => b.recognition_duration === first.recognition_duration
  );

  const targetUserId =
    params.user_id ?? userId ?? first.user_id ?? auth.currentUser?.uid ?? '';
  const newNumericId = generateSecureBatchId();
  const updatedAt = new Date().toISOString();

  const mergedBatch: Batch = {
    id: newNumericId,
    comment: params.newComment ?? '',
    region_id: allSameRegion ? first.region_id : 0,
    district_id: allSameRegion && allSameDistrict ? first.district_id : 0,
    group_id: allSameGroup ? first.group_id : 0,
    unit_scope: allSameUnit && first.unit_scope ? first.unit_scope : 'mixed',
    recognition_type: allSameType ? first.recognition_type : (first.recognition_type ?? ''),
    recognition_duration: allSameDuration ? first.recognition_duration : '',
    code_mode: mergedCodeMode,
    created_at: computeLatestBatchTimestamp(existingBatches),
    updated_at: updatedAt,
    ...(targetUserId ? { user_id: targetUserId } : {})
  };

  return { mergedBatch, targetUserId };
}

export async function mergeBatches(params: MergeBatchesParams, userId?: string): Promise<Batch> {
  const uniqueBatchIds = Array.from(new Set(params.batchIds ?? []));
  if (uniqueBatchIds.length < 2) {
    throw new Error('Se requieren al menos 2 lotes para fusionar');
  }

  const fetchedBatches = await Promise.all(uniqueBatchIds.map((id) => getBatchById(id)));
  const existingBatches = fetchedBatches.filter((b): b is Batch => b !== null);

  if (existingBatches.length < 2) {
    throw new Error('No se encontraron suficientes lotes válidos para fusionar');
  }

  const membersByBatch = await Promise.all(
    existingBatches.map(async (b) => {
      const members = await getMembersByBatchId(b.id, userId ?? b.user_id);
      return { batch: b, members };
    })
  );

  const sourceModes = membersByBatch.map(({ batch, members }) =>
    inferBatchCodeMode(members, batch)
  );
  const mergedCodeMode: BatchCodeMode = sourceModes.every((m) => m === sourceModes[0])
    ? sourceModes[0]
    : 'manual';

  const { mergedBatch: mergedBatchBase, targetUserId } = buildMergedBatchRecord(
    existingBatches,
    params,
    mergedCodeMode,
    userId
  );
  const newNumericId = mergedBatchBase.id;

  const resolution = deduplicateMergedMembers(membersByBatch, {
    targetBatchId: newNumericId,
    targetUserId
  });

  const sanitizedEntries = resolution.survivingEntries.map(({ member, docId }) => ({
    docId,
    member: sanitizeMemberForSave(member, targetUserId)
  }));
  const survivingMembers = sanitizedEntries.map((entry) => entry.member);
  const survivingDocIds = new Set(sanitizedEntries.map((entry) => entry.docId));

  const mergedBatch: Batch = {
    ...mergedBatchBase,
    summary: deriveBatchSummary(survivingMembers, mergedBatchBase, getBundledHierarchyData())
  };

  const createOps: ((batch: WriteBatch) => void)[] = [];
  for (const { docId, member } of sanitizedEntries) {
    const memberRef = doc(db, 'scout_members', docId);
    createOps.push((batchOp) => batchOp.set(memberRef, member));
  }
  // Place merged batch document in the final create chunk
  const newBatchRef = doc(db, 'batches', String(newNumericId));
  createOps.push((batchOp) => batchOp.set(newBatchRef, mergedBatch));

  const deleteOps: ((batch: WriteBatch) => void)[] = [];
  for (const oldDocId of resolution.allSourceDocIds) {
    if (!survivingDocIds.has(oldDocId)) {
      const oldMemberRef = doc(db, 'scout_members', oldDocId);
      deleteOps.push((batchOp) => batchOp.delete(oldMemberRef));
    }
  }
  for (const sourceBatch of existingBatches) {
    const oldBatchRef = doc(db, 'batches', String(sourceBatch.id));
    deleteOps.push((batchOp) => batchOp.delete(oldBatchRef));
  }

  try {
    if (createOps.length + deleteOps.length <= 450) {
      await commitChunkedBatches([...createOps, ...deleteOps], 450, { batchId: newNumericId });
    } else {
      await commitChunkedBatches(createOps, 450, { batchId: newNumericId });
      await commitChunkedBatches(deleteOps, 450, { batchId: newNumericId });
    }
  } catch (err) {
    const affectedIds = [newNumericId, ...existingBatches.map((b) => b.id)];
    await evictBatchMembersFromCache(affectedIds, targetUserId);
    throw err;
  }

  const sourceBatchIds = existingBatches.map((b) => b.id);
  await removeBatchesFromCache(sourceBatchIds, targetUserId);
  await evictBatchMembersFromCache(sourceBatchIds, targetUserId);
  await upsertBatchInCache(mergedBatch, targetUserId);
  await seedBatchMembersCache(
    mergedBatch.id,
    survivingMembers,
    targetUserId,
    mergedBatch.updated_at,
    true
  );

  return mergedBatch;
}
