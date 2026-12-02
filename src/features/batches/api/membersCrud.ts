import {
  collection,
  doc,
  getDocs,
  query,
  where,
  WriteBatch
} from 'firebase/firestore';
import { db, auth } from '../../../lib/firebase';
import { createKeyedSessionCache } from '../../../lib/sessionCache';
import {
  deletePersistentEntries,
  getPersistentEntries,
  LONG_CACHE_TTL_MS,
  setPersistentEntries,
  setPersistentEntry
} from '../../../lib/persistentCache';
import type { ScoutMember } from '../types';
import {
  isGenericIdentity,
  getMemberDocId,
  normalizeCedula
} from '../utils/memberIdentity';
import { deriveBatchSummary } from '../utils/batchTerritorial';
import { getBundledHierarchyData } from './hierarchyApi';
import {
  commitChunkedBatches,
  getCachedBatchVersion,
  patchBatchSummaryInCache,
  resolveOrFetchBatchById
} from './batchesStore';

export { isGenericIdentity, getMemberDocId };

const MAX_FIRESTORE_IN_CLAUSE = 30;
const CHUNK_QUERY_CONCURRENCY = 4;

interface CachedBatchMembersRecord {
  members: ScoutMember[];
  batchVersion?: string;
}

interface PersistedBatchMembersSnapshot {
  members: ScoutMember[];
  legacyDocIds: Record<string, string>;
  batchVersion?: string;
}

const membersByBatchCache = createKeyedSessionCache<number, CachedBatchMembersRecord>();
const legacyDocIdByCanonicalKey = createKeyedSessionCache<string, string>();
const inFlightByBatchId = new Map<number, Promise<ScoutMember[]>>();

function getBatchMembersPersistentKey(uid: string, batchId: number): string {
  return `batch_members:${uid}:${batchId}`;
}

function resolveTargetUid(userId?: string): string {
  return userId ?? auth.currentUser?.uid ?? '';
}

function isBatchMembersVersionFresh(
  cachedVersion?: string,
  expectedVersion?: string
): boolean {
  if (!expectedVersion) {
    return true;
  }
  return cachedVersion === expectedVersion;
}

function serializeLegacyDocIdsForMembers(members: ScoutMember[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const member of members) {
    const canonical = getMemberDocId(member);
    const legacy = legacyDocIdByCanonicalKey.get(canonical);
    if (legacy && legacy !== canonical) {
      result[canonical] = legacy;
    }
  }
  return result;
}

function restoreLegacyDocIds(legacyDocIds?: Record<string, string>): void {
  if (!legacyDocIds) return;
  for (const [canonical, actual] of Object.entries(legacyDocIds)) {
    if (canonical && actual && actual !== canonical) {
      legacyDocIdByCanonicalKey.set(canonical, actual);
    }
  }
}

async function persistBatchMembersSnapshot(
  batchId: number,
  uid: string,
  members: ScoutMember[],
  batchVersion?: string,
  notifyTabs = false
): Promise<void> {
  if (Number.isNaN(batchId) || !uid) return;
  await setPersistentEntry<PersistedBatchMembersSnapshot>(
    getBatchMembersPersistentKey(uid, batchId),
    uid,
    {
      members,
      legacyDocIds: serializeLegacyDocIdsForMembers(members),
      ...(batchVersion ? { batchVersion } : {})
    },
    LONG_CACHE_TTL_MS,
    notifyTabs
  );
}

interface FirestoreDocLike {
  id?: string;
  data?: () => unknown;
}

export interface MemberUpdateEntry {
  previous?: ScoutMember;
  next: ScoutMember;
}

export function buildMembersQueryForBatch(batchId: number) {
  return query(collection(db, 'scout_members'), where('batch_id', '==', batchId));
}

export function buildMembersQueryForBatchChunk(batchIds: number[]) {
  return query(collection(db, 'scout_members'), where('batch_id', 'in', batchIds));
}

export function buildMembersQueryForUser(userId: string) {
  return query(collection(db, 'scout_members'), where('user_id', '==', userId));
}

const OPTIONAL_MEMBER_STRING_FIELDS = [
  'unit',
  'region_name',
  'district_name',
  'group_name',
  'position_in_group',
  'institutional_position',
  'member_category',
  'scout_progression',
  'solvent_until',
  'avatar_url',
  'impeesa_uuid',
  'admission_date',
  'entry_date',
  'promise_date',
  'email',
  'phone',
  'recognition_code',
  'exceptional_reason'
] as const;

const OPTIONAL_MEMBER_NUMBER_FIELDS = [
  'region_id',
  'district_id',
  'group_id',
  'unit_id',
  'batch_id'
] as const;

export function sanitizeMemberForSave(member: ScoutMember, userId?: string): ScoutMember {
  const targetUserId = member.user_id ?? userId ?? auth.currentUser?.uid ?? '';
  const sanitized: ScoutMember = {
    identity: member.identity,
    first_names: member.first_names,
    last_names: member.last_names,
    birth_date: member.birth_date,
    member_type: member.member_type,
    status: member.status,
    verified_in_registry: Boolean(member.verified_in_registry)
  };

  const targetRecord = sanitized as unknown as Record<string, unknown>;
  const sourceRecord = member as unknown as Record<string, unknown>;

  for (const key of OPTIONAL_MEMBER_STRING_FIELDS) {
    const val = sourceRecord[key];
    if (val) {
      targetRecord[key] = val;
    }
  }

  for (const key of OPTIONAL_MEMBER_NUMBER_FIELDS) {
    const val = sourceRecord[key];
    if (typeof val === 'number' && !Number.isNaN(val)) {
      targetRecord[key] = val;
    }
  }

  if (member.is_solvent !== undefined) {
    sanitized.is_solvent = member.is_solvent;
  }

  if (targetUserId) {
    sanitized.user_id = targetUserId;
  }

  return sanitized;
}

function recordLegacyDocIdIfNeeded(docSnapshot: FirestoreDocLike, member: ScoutMember): void {
  if (!docSnapshot.id) return;
  const canonical = getMemberDocId(member);
  if (docSnapshot.id !== canonical) {
    legacyDocIdByCanonicalKey.set(canonical, docSnapshot.id);
  }
}

export function resolveActualFirestoreDocId(member: ScoutMember): string {
  const canonical = getMemberDocId(member);
  return legacyDocIdByCanonicalKey.get(canonical) ?? canonical;
}

function filterUniqueDraftMembers(
  withoutCode: ScoutMember[],
  excludedIdentities: Set<string>
): ScoutMember[] {
  const seenDraftIdentities = new Set<string>();
  const drafts: ScoutMember[] = [];

  for (const m of withoutCode) {
    if (isGenericIdentity(m.identity)) {
      drafts.push(m);
      continue;
    }
    const normalizedId = normalizeCedula(m.identity);
    if (!excludedIdentities.has(normalizedId) && !seenDraftIdentities.has(normalizedId)) {
      seenDraftIdentities.add(normalizedId);
      drafts.push(m);
    }
  }

  return drafts;
}

export function deduplicateBatchMembers(batchMembers: ScoutMember[]): ScoutMember[] {
  const withCode = batchMembers.filter((m) => Boolean(m.recognition_code?.trim()));
  const withoutCode = batchMembers.filter((m) => !m.recognition_code?.trim());

  if (withCode.length === 0) {
    return filterUniqueDraftMembers(withoutCode, new Set<string>());
  }

  const seenCodedIdentities = new Set<string>();
  const finalized: ScoutMember[] = [];
  const finalizedIdentities = new Set<string>();

  for (const m of withCode) {
    if (isGenericIdentity(m.identity)) {
      finalized.push(m);
      continue;
    }
    const normalizedId = normalizeCedula(m.identity);
    if (!seenCodedIdentities.has(normalizedId)) {
      seenCodedIdentities.add(normalizedId);
      finalized.push(m);
    }
    finalizedIdentities.add(normalizedId);
  }

  const remainingDrafts = filterUniqueDraftMembers(withoutCode, finalizedIdentities);
  return [...finalized, ...remainingDrafts];
}

function mergeMembersForBatch(
  existing: ScoutMember[],
  incoming: ScoutMember[],
  removedCanonicalDocIds: Set<string> = new Set()
): ScoutMember[] {
  const incomingByDocId = new Map<string, ScoutMember>();
  for (const member of incoming) {
    incomingByDocId.set(getMemberDocId(member), member);
  }

  const merged: ScoutMember[] = [];
  for (const member of existing) {
    const docId = getMemberDocId(member);
    if (!removedCanonicalDocIds.has(docId) && !incomingByDocId.has(docId)) {
      merged.push(member);
    }
  }
  merged.push(...incoming);
  return deduplicateBatchMembers(merged);
}

export async function seedBatchMembersCache(
  batchId: number,
  members: ScoutMember[],
  userId?: string,
  batchVersion?: string,
  notifyTabs = false
): Promise<void> {
  const numericBatchId = Number(batchId);
  if (Number.isNaN(numericBatchId)) return;
  const deduped = deduplicateBatchMembers(members);
  const resolvedVersion = batchVersion ?? getCachedBatchVersion(numericBatchId, userId);
  membersByBatchCache.set(numericBatchId, {
    members: deduped,
    batchVersion: resolvedVersion
  });
  const targetUid = resolveTargetUid(userId ?? deduped[0]?.user_id);
  if (targetUid) {
    await persistBatchMembersSnapshot(
      numericBatchId,
      targetUid,
      deduped,
      resolvedVersion,
      notifyTabs
    );
  }
}

export function getCachedMembersForBatch(batchId: number, userId?: string): ScoutMember[] | null {
  const numericBatchId = Number(batchId);
  if (Number.isNaN(numericBatchId)) return null;
  const cached = membersByBatchCache.get(numericBatchId);
  if (!cached) return null;
  const expectedVersion = getCachedBatchVersion(numericBatchId, userId);
  if (!isBatchMembersVersionFresh(cached.batchVersion, expectedVersion)) {
    return null;
  }
  return cached.members;
}

export async function evictBatchMembersFromCache(
  batchIds: number[],
  userId?: string
): Promise<void> {
  if (batchIds.length === 0) return;
  const targetUid = resolveTargetUid(userId);
  const keysToDelete: string[] = [];
  for (const rawId of batchIds) {
    const id = Number(rawId);
    if (Number.isNaN(id)) continue;
    membersByBatchCache.delete(id);
    if (targetUid) {
      keysToDelete.push(getBatchMembersPersistentKey(targetUid, id));
    }
  }
  if (keysToDelete.length > 0 && targetUid) {
    await deletePersistentEntries(keysToDelete, targetUid, false);
  }
}

function extractSnapshotDocs(
  querySnapshot: Awaited<ReturnType<typeof getDocs>> | undefined
): FirestoreDocLike[] {
  const rawDocs: FirestoreDocLike[] = [];
  if (Array.isArray(querySnapshot?.docs)) {
    rawDocs.push(...querySnapshot.docs);
  } else if (typeof querySnapshot?.forEach === 'function') {
    querySnapshot.forEach((docSnap) => rawDocs.push(docSnap));
  }
  return rawDocs;
}

async function runWithConcurrencyLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let nextIndex = 0;
  const activeWorkers = Math.min(limit, items.length);
  const runners = Array.from({ length: activeWorkers }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      await worker(items[current]);
    }
  });
  await Promise.all(runners);
}

export async function getMembersByBatchIds(
  batchIds: number[],
  userId?: string
): Promise<ScoutMember[]> {
  const uniqueBatchIds = Array.from(
    new Set(batchIds.map((id) => Number(id)).filter((id) => Number.isFinite(id)))
  );
  if (uniqueBatchIds.length === 0) {
    return [];
  }

  const targetUid = resolveTargetUid(userId);
  const resolvedByBatch = new Map<number, ScoutMember[]>();
  const awaitedInFlight = new Map<number, Promise<ScoutMember[]>>();
  const ramMissIds: number[] = [];

  for (const batchId of uniqueBatchIds) {
    const expectedVersion = getCachedBatchVersion(batchId, targetUid);
    const ramRecord = membersByBatchCache.get(batchId);
    if (ramRecord && isBatchMembersVersionFresh(ramRecord.batchVersion, expectedVersion)) {
      resolvedByBatch.set(batchId, ramRecord.members);
      continue;
    }

    const existingPromise = inFlightByBatchId.get(batchId);
    if (existingPromise) {
      awaitedInFlight.set(batchId, existingPromise);
      continue;
    }

    ramMissIds.push(batchId);
  }

  const missingBatchIds: number[] = [];
  const resolvers = new Map<
    number,
    { resolve: (members: ScoutMember[]) => void; reject: (err: unknown) => void }
  >();

  // Register inFlight promises synchronously BEFORE awaiting IndexedDB so concurrent
  // calls (e.g. React StrictMode double-effects) deduplicate across the async IDB window.
  for (const batchId of ramMissIds) {
    let resolveFn!: (members: ScoutMember[]) => void;
    let rejectFn!: (err: unknown) => void;
    const promise = new Promise<ScoutMember[]>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    promise.catch(() => {});
    resolvers.set(batchId, { resolve: resolveFn, reject: rejectFn });
    inFlightByBatchId.set(batchId, promise);
  }

  try {
    if (ramMissIds.length > 0 && targetUid) {
      const keys = ramMissIds.map((id) => getBatchMembersPersistentKey(targetUid, id));
      const persistedMap = await getPersistentEntries<PersistedBatchMembersSnapshot>(keys);

      for (const batchId of ramMissIds) {
        const key = getBatchMembersPersistentKey(targetUid, batchId);
        const persisted = persistedMap.get(key);
        const expectedVersion = getCachedBatchVersion(batchId, targetUid);

        if (
          persisted &&
          Array.isArray(persisted.members) &&
          isBatchMembersVersionFresh(persisted.batchVersion, expectedVersion)
        ) {
          restoreLegacyDocIds(persisted.legacyDocIds);
          membersByBatchCache.set(batchId, {
            members: persisted.members,
            batchVersion: persisted.batchVersion
          });
          resolvedByBatch.set(batchId, persisted.members);
          resolvers.get(batchId)?.resolve(persisted.members);
          resolvers.delete(batchId);
          inFlightByBatchId.delete(batchId);
        } else {
          missingBatchIds.push(batchId);
        }
      }
    } else {
      missingBatchIds.push(...ramMissIds);
    }

    if (missingBatchIds.length > 0) {
      const chunks: number[][] = [];
      for (let i = 0; i < missingBatchIds.length; i += MAX_FIRESTORE_IN_CLAUSE) {
        const chunk = missingBatchIds.slice(i, i + MAX_FIRESTORE_IN_CLAUSE);
        if (chunk.length > 0) {
          chunks.push(chunk);
        }
      }

      await runWithConcurrencyLimit(chunks, CHUNK_QUERY_CONCURRENCY, async (chunk) => {
        try {
          const q =
            chunk.length === 1
              ? buildMembersQueryForBatch(chunk[0])
              : buildMembersQueryForBatchChunk(chunk);
          const querySnapshot = await getDocs(q);
          const rawDocs = extractSnapshotDocs(querySnapshot);

          const groupedByBatch = new Map<number, ScoutMember[]>();
          for (const id of chunk) {
            groupedByBatch.set(id, []);
          }

          for (const docSnapshot of rawDocs) {
            const rawData =
              typeof docSnapshot.data === 'function' ? docSnapshot.data() : docSnapshot;
            const member = rawData as ScoutMember;
            recordLegacyDocIdIfNeeded(docSnapshot, member);
            const memberBatchId =
              member.batch_id !== undefined && Number.isFinite(Number(member.batch_id))
                ? Number(member.batch_id)
                : chunk.length === 1
                  ? chunk[0]
                  : NaN;
            if (!Number.isNaN(memberBatchId) && groupedByBatch.has(memberBatchId)) {
              groupedByBatch.get(memberBatchId)!.push(member);
            }
          }

          const persistEntries: Array<{
            key: string;
            uid: string;
            value: PersistedBatchMembersSnapshot;
          }> = [];

          for (const id of chunk) {
            const deduped = deduplicateBatchMembers(groupedByBatch.get(id) ?? []);
            const batchVersion = getCachedBatchVersion(id, targetUid);
            membersByBatchCache.set(id, { members: deduped, batchVersion });
            resolvedByBatch.set(id, deduped);

            const scopeUid = targetUid || deduped[0]?.user_id || '';
            if (scopeUid) {
              persistEntries.push({
                key: getBatchMembersPersistentKey(scopeUid, id),
                uid: scopeUid,
                value: {
                  members: deduped,
                  legacyDocIds: serializeLegacyDocIdsForMembers(deduped),
                  ...(batchVersion ? { batchVersion } : {})
                }
              });
            }

            resolvers.get(id)?.resolve(deduped);
            resolvers.delete(id);
            inFlightByBatchId.delete(id);
          }

          if (persistEntries.length > 0) {
            await setPersistentEntries(persistEntries, LONG_CACHE_TTL_MS, false);
          }
        } catch (err) {
          for (const id of chunk) {
            resolvers.get(id)?.reject(err);
            resolvers.delete(id);
            inFlightByBatchId.delete(id);
          }
          throw err;
        }
      });
    }
  } catch (err) {
    for (const [id, resolver] of resolvers.entries()) {
      resolver.reject(err);
      inFlightByBatchId.delete(id);
    }
    throw err;
  }

  if (awaitedInFlight.size > 0) {
    await Promise.all(
      Array.from(awaitedInFlight.entries()).map(async ([batchId, promise]) => {
        const members = await promise;
        resolvedByBatch.set(batchId, members);
      })
    );
  }

  const combined: ScoutMember[] = [];
  for (const batchId of uniqueBatchIds) {
    const members = resolvedByBatch.get(batchId);
    if (members && members.length > 0) {
      combined.push(...members);
    }
  }
  return combined;
}

export async function getMembersByBatchId(
  batchId: number,
  userId?: string
): Promise<ScoutMember[]> {
  const numericBatchId = Number(batchId);
  if (Number.isNaN(numericBatchId)) {
    return [];
  }
  return getMembersByBatchIds([numericBatchId], userId);
}

export async function createMember(member: ScoutMember, userId?: string): Promise<ScoutMember> {
  const newMember = sanitizeMemberForSave(member, userId);
  const docId = getMemberDocId(newMember);
  const resolvedUserId = newMember.user_id ?? userId;
  const batchId =
    newMember.batch_id !== undefined && Number.isFinite(Number(newMember.batch_id))
      ? Number(newMember.batch_id)
      : undefined;

  const operations: ((batch: WriteBatch) => void)[] = [
    (batchOp) => batchOp.set(doc(db, 'scout_members', docId), newMember)
  ];

  let nextMembers: ScoutMember[] | null = null;
  let nextSummary: ReturnType<typeof deriveBatchSummary> | null = null;
  const updatedAt = new Date().toISOString();

  if (batchId !== undefined) {
    const [existingMembers, parentBatch] = await Promise.all([
      getMembersByBatchId(batchId, resolvedUserId),
      resolveOrFetchBatchById(batchId, resolvedUserId)
    ]);
    nextMembers = mergeMembersForBatch(existingMembers, [newMember]);
    nextSummary = deriveBatchSummary(nextMembers, parentBatch, getBundledHierarchyData());
    const batchRef = doc(db, 'batches', String(batchId));
    operations.push((batchOp) =>
      batchOp.update(batchRef, { summary: nextSummary, updated_at: updatedAt })
    );
  }

  try {
    await commitChunkedBatches(operations, 450, { batchId });
  } catch (err) {
    if (batchId !== undefined) {
      await evictBatchMembersFromCache([batchId], resolvedUserId);
    }
    throw err;
  }

  if (batchId !== undefined && nextMembers && nextSummary) {
    await patchBatchSummaryInCache(batchId, nextSummary, updatedAt, resolvedUserId);
    await seedBatchMembersCache(batchId, nextMembers, resolvedUserId, updatedAt, true);
  }

  return newMember;
}

export async function saveBatchMemberUpdates(
  updates: MemberUpdateEntry[],
  userId?: string,
  chunkSize = 450
): Promise<ScoutMember[]> {
  if (!updates || updates.length === 0) {
    return [];
  }

  const sanitizedMembers: ScoutMember[] = [];
  const operations: ((batch: WriteBatch) => void)[] = [];
  const removedCanonicalDocIds = new Set<string>();
  const targetDocIds = new Set<string>();
  const deletedLegacyKeys: string[] = [];
  const distinctBatchIds = new Set<number>();

  for (const entry of updates) {
    const sanitized = sanitizeMemberForSave(entry.next, userId);
    const newDocId = getMemberDocId(sanitized);
    sanitizedMembers.push(sanitized);
    targetDocIds.add(newDocId);

    if (sanitized.batch_id !== undefined && Number.isFinite(Number(sanitized.batch_id))) {
      distinctBatchIds.add(Number(sanitized.batch_id));
    }

    const newDocRef = doc(db, 'scout_members', newDocId);
    operations.push((batch) => batch.set(newDocRef, sanitized));

    if (entry.previous) {
      const prevCanonical = getMemberDocId(entry.previous);
      const oldActualDocId = resolveActualFirestoreDocId(entry.previous);
      if (oldActualDocId !== newDocId) {
        const oldDocRef = doc(db, 'scout_members', oldActualDocId);
        operations.push((batch) => batch.delete(oldDocRef));
        deletedLegacyKeys.push(prevCanonical);
      }
      if (prevCanonical !== newDocId) {
        removedCanonicalDocIds.add(prevCanonical);
      }
    }
  }

  if (distinctBatchIds.size > 1) {
    throw new Error('saveBatchMemberUpdates solo admite actualizaciones de un único lote a la vez');
  }

  for (const kept of targetDocIds) {
    removedCanonicalDocIds.delete(kept);
  }

  const resolvedUserId = userId ?? sanitizedMembers[0]?.user_id;
  const batchId = distinctBatchIds.size === 1 ? Array.from(distinctBatchIds)[0] : undefined;

  let nextMembers: ScoutMember[] | null = null;
  let nextSummary: ReturnType<typeof deriveBatchSummary> | null = null;
  const updatedAt = new Date().toISOString();

  if (batchId !== undefined) {
    const [existingMembers, parentBatch] = await Promise.all([
      getMembersByBatchId(batchId, resolvedUserId),
      resolveOrFetchBatchById(batchId, resolvedUserId)
    ]);
    nextMembers = mergeMembersForBatch(existingMembers, sanitizedMembers, removedCanonicalDocIds);
    nextSummary = deriveBatchSummary(nextMembers, parentBatch, getBundledHierarchyData());
    const batchRef = doc(db, 'batches', String(batchId));
    operations.push((batchOp) =>
      batchOp.update(batchRef, { summary: nextSummary, updated_at: updatedAt })
    );
  }

  try {
    await commitChunkedBatches(operations, chunkSize, { batchId });
  } catch (err) {
    if (batchId !== undefined) {
      await evictBatchMembersFromCache([batchId], resolvedUserId);
    }
    throw err;
  }

  for (const key of deletedLegacyKeys) {
    legacyDocIdByCanonicalKey.delete(key);
  }

  if (batchId !== undefined && nextMembers && nextSummary) {
    await patchBatchSummaryInCache(batchId, nextSummary, updatedAt, resolvedUserId);
    await seedBatchMembersCache(batchId, nextMembers, resolvedUserId, updatedAt, true);
  }

  return sanitizedMembers;
}

export async function updateMember(member: ScoutMember, userId?: string): Promise<ScoutMember> {
  const [saved] = await saveBatchMemberUpdates([{ next: member }], userId);
  return saved;
}

export async function batchUpdateMembers(
  members: ScoutMember[],
  userId?: string,
  chunkSize = 450
): Promise<ScoutMember[]> {
  if (!members || members.length === 0) {
    return [];
  }
  return saveBatchMemberUpdates(
    members.map((next) => ({ next })),
    userId,
    chunkSize
  );
}

export const batchSaveMembers = batchUpdateMembers;

export async function deleteBatchMember(member: ScoutMember, userId?: string): Promise<void> {
  const canonicalDocId = getMemberDocId(member);
  const actualDocId = resolveActualFirestoreDocId(member);
  const resolvedUserId = userId ?? member.user_id;
  const batchId =
    member.batch_id !== undefined && Number.isFinite(Number(member.batch_id))
      ? Number(member.batch_id)
      : undefined;

  const operations: ((batch: WriteBatch) => void)[] = [
    (batchOp) => batchOp.delete(doc(db, 'scout_members', actualDocId))
  ];

  let nextMembers: ScoutMember[] | null = null;
  let nextSummary: ReturnType<typeof deriveBatchSummary> | null = null;
  const updatedAt = new Date().toISOString();

  if (batchId !== undefined) {
    const [existingMembers, parentBatch] = await Promise.all([
      getMembersByBatchId(batchId, resolvedUserId),
      resolveOrFetchBatchById(batchId, resolvedUserId)
    ]);
    nextMembers = existingMembers.filter((m) => getMemberDocId(m) !== canonicalDocId);
    nextSummary = deriveBatchSummary(nextMembers, parentBatch, getBundledHierarchyData());
    const batchRef = doc(db, 'batches', String(batchId));
    operations.push((batchOp) =>
      batchOp.update(batchRef, { summary: nextSummary, updated_at: updatedAt })
    );
  }

  try {
    await commitChunkedBatches(operations, 450, { batchId });
  } catch (err) {
    if (batchId !== undefined) {
      await evictBatchMembersFromCache([batchId], resolvedUserId);
    }
    throw err;
  }

  legacyDocIdByCanonicalKey.delete(canonicalDocId);

  if (batchId !== undefined && nextMembers && nextSummary) {
    await patchBatchSummaryInCache(batchId, nextSummary, updatedAt, resolvedUserId);
    await seedBatchMembersCache(batchId, nextMembers, resolvedUserId, updatedAt, true);
  }
}
