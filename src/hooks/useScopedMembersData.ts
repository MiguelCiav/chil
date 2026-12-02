import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getAllBatches,
  getHierarchyData,
  getMembersByBatchIds
} from '../features/batches/api';
import { getAllRecognitionTypes } from '../features/recognitions/api';
import type { RecognitionType } from '../features/recognitions/types';
import {
  Batch,
  BATCH_SUMMARY_VERSION,
  HierarchyData,
  ScoutMember
} from '../types';

export interface UseScopedMembersDataOptions {
  userId?: string;
  requiredBatchIds?: number[];
  selectRequiredBatchIds?: (batches: Batch[]) => number[];
}

export interface UseScopedMembersDataResult {
  batches: Batch[];
  members: ScoutMember[];
  hierarchy: HierarchyData;
  recognitionTypes: RecognitionType[];
  loadedBatchIds: ReadonlySet<number>;
  loading: boolean;
  loadingHistory: boolean;
  error: string | null;
  historyError: string | null;
  refresh: () => void;
  retryHistoryLoad: () => void;
  loadAllHistory: () => Promise<ScoutMember[]>;
  unloadedOlderBatchCount: number;
  unloadedOlderMemberCount: number | null;
  isFullHistoryLoaded: boolean;
}

const EMPTY_HIERARCHY: HierarchyData = {
  regions: [],
  districts: [],
  groups: []
};

function mergeMembersIntoBatchMap(
  currentMap: ReadonlyMap<number, ScoutMember[]>,
  fetchedBatchIds: readonly number[],
  fetchedMembers: readonly ScoutMember[]
): Map<number, ScoutMember[]> {
  const next = new Map<number, ScoutMember[]>(currentMap);
  const grouped = new Map<number, ScoutMember[]>();

  for (const batchId of fetchedBatchIds) {
    grouped.set(batchId, []);
  }

  for (const member of fetchedMembers) {
    if (member.batch_id === undefined) continue;
    const bucket = grouped.get(member.batch_id) ?? [];
    bucket.push(member);
    grouped.set(member.batch_id, bucket);
  }

  grouped.forEach((batchMembers, batchId) => {
    next.set(batchId, batchMembers);
  });

  return next;
}

function flattenBatchMembers(
  batches: readonly Batch[],
  membersByBatchId: ReadonlyMap<number, ScoutMember[]>
): ScoutMember[] {
  const result: ScoutMember[] = [];
  const emittedBatchIds = new Set<number>();

  for (const batch of batches) {
    const batchMembers = membersByBatchId.get(batch.id);
    if (batchMembers && batchMembers.length > 0) {
      result.push(...batchMembers);
    }
    emittedBatchIds.add(batch.id);
  }

  membersByBatchId.forEach((batchMembers, batchId) => {
    if (!emittedBatchIds.has(batchId) && batchMembers.length > 0) {
      result.push(...batchMembers);
    }
  });

  return result;
}

/**
 * Shared two-phase scoped member loader for historical analytics and summary views.
 * Phase 1 loads batches, hierarchy, and recognition types; Phase 2 monotonically
 * accumulates per-batch members for `requiredBatchIds` with sequence cancellation.
 */
export function useScopedMembersData({
  userId,
  requiredBatchIds,
  selectRequiredBatchIds
}: UseScopedMembersDataOptions): UseScopedMembersDataResult {
  const [batches, setBatches] = useState<Batch[]>([]);
  const [hierarchy, setHierarchy] = useState<HierarchyData>(EMPTY_HIERARCHY);
  const [recognitionTypes, setRecognitionTypes] = useState<RecognitionType[]>([]);
  const [membersByBatchId, setMembersByBatchId] = useState<Map<number, ScoutMember[]>>(
    () => new Map()
  );
  const [error, setError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [reloadTrigger, setReloadTrigger] = useState(0);
  const [historyRetryCounter, setHistoryRetryCounter] = useState(0);
  const [isManualLoadingAll, setIsManualLoadingAll] = useState(false);

  const currentLoadKey = `${userId ?? '__anon__'}:${reloadTrigger}`;
  const [settledLoadKey, setSettledLoadKey] = useState<string | null>(null);

  const loading = settledLoadKey !== currentLoadKey;

  const requestSeqRef = useRef(0);
  const batchesRef = useRef<Batch[]>(batches);
  const membersByBatchIdRef = useRef<Map<number, ScoutMember[]>>(membersByBatchId);
  const requiredBatchIdsRef = useRef(requiredBatchIds);
  const selectRequiredBatchIdsRef = useRef(selectRequiredBatchIds);

  useEffect(() => {
    batchesRef.current = batches;
  }, [batches]);

  useEffect(() => {
    membersByBatchIdRef.current = membersByBatchId;
  }, [membersByBatchId]);

  useEffect(() => {
    requiredBatchIdsRef.current = requiredBatchIds;
  }, [requiredBatchIds]);

  useEffect(() => {
    selectRequiredBatchIdsRef.current = selectRequiredBatchIds;
  }, [selectRequiredBatchIds]);

  // Phase 1 (+ initial scoped Phase 2 batch hydration in one settled transition)
  useEffect(() => {
    let isCancelled = false;
    const seq = ++requestSeqRef.current;

    Promise.all([
      getAllBatches(userId),
      getHierarchyData(),
      getAllRecognitionTypes(userId)
    ])
      .then(async ([batchList, hierarchyData, recTypes]) => {
        if (isCancelled || seq !== requestSeqRef.current) return;

        const safeBatches = batchList ?? [];
        const safeHierarchy: HierarchyData = {
          regions: hierarchyData?.regions ?? [],
          districts: hierarchyData?.districts ?? [],
          groups: hierarchyData?.groups ?? []
        };
        const safeRecTypes = recTypes ?? [];

        const initialRawIds =
          requiredBatchIdsRef.current !== undefined
            ? requiredBatchIdsRef.current
            : selectRequiredBatchIdsRef.current
              ? selectRequiredBatchIdsRef.current(safeBatches)
              : [];
        const initialUniqueIds = Array.from(new Set(initialRawIds));

        let initialMap = new Map<number, ScoutMember[]>();
        let initialHistoryError: string | null = null;

        if (initialUniqueIds.length > 0) {
          try {
            const initialMembers = await getMembersByBatchIds(initialUniqueIds, userId);
            if (isCancelled || seq !== requestSeqRef.current) return;
            initialMap = mergeMembersIntoBatchMap(initialMap, initialUniqueIds, initialMembers);
          } catch (memberErr: unknown) {
            if (isCancelled || seq !== requestSeqRef.current) return;
            console.error('Failed to load initial scoped batch members:', memberErr);
            initialHistoryError =
              memberErr instanceof Error && memberErr.message
                ? memberErr.message
                : 'No se pudieron cargar los registros de los lotes seleccionados.';
          }
        }

        batchesRef.current = safeBatches;
        membersByBatchIdRef.current = initialMap;
        setBatches(safeBatches);
        setHierarchy(safeHierarchy);
        setRecognitionTypes(safeRecTypes);
        setMembersByBatchId(initialMap);
        setError(null);
        setHistoryError(initialHistoryError);
        setSettledLoadKey(currentLoadKey);
      })
      .catch((err: unknown) => {
        if (isCancelled || seq !== requestSeqRef.current) return;
        console.error('Failed to load scoped catalog data:', err);
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Error al cargar los datos del catálogo';
        batchesRef.current = [];
        membersByBatchIdRef.current = new Map();
        setBatches([]);
        setMembersByBatchId(new Map());
        setError(message);
        setHistoryError(null);
        setSettledLoadKey(currentLoadKey);
      });

    return () => {
      isCancelled = true;
    };
  }, [userId, reloadTrigger, currentLoadKey]);

  const effectiveRequiredBatchIds = useMemo(() => {
    if (requiredBatchIds !== undefined) {
      return Array.from(new Set(requiredBatchIds));
    }
    if (selectRequiredBatchIds) {
      return Array.from(new Set(selectRequiredBatchIds(batches)));
    }
    return [];
  }, [requiredBatchIds, selectRequiredBatchIds, batches]);

  const loadedBatchIds = useMemo<ReadonlySet<number>>(
    () => new Set(membersByBatchId.keys()),
    [membersByBatchId]
  );

  const missingBatchIds = useMemo(
    () => effectiveRequiredBatchIds.filter((id) => !loadedBatchIds.has(id)),
    [effectiveRequiredBatchIds, loadedBatchIds]
  );

  const missingBatchIdsKey = useMemo(
    () => [...missingBatchIds].sort((a, b) => a - b).join(','),
    [missingBatchIds]
  );

  // Phase 2: incremental delta loading when scope expands
  useEffect(() => {
    if (loading || error || historyError || !missingBatchIdsKey) {
      return;
    }

    const idsToFetch = missingBatchIdsKey
      .split(',')
      .map((raw) => Number(raw))
      .filter((id) => Number.isFinite(id));

    if (idsToFetch.length === 0) {
      return;
    }

    let isCancelled = false;
    const seq = ++requestSeqRef.current;

    getMembersByBatchIds(idsToFetch, userId)
      .then((fetchedMembers) => {
        if (isCancelled || seq !== requestSeqRef.current) return;
        setMembersByBatchId((prev) => {
          const next = mergeMembersIntoBatchMap(prev, idsToFetch, fetchedMembers);
          membersByBatchIdRef.current = next;
          return next;
        });
        setHistoryError(null);
      })
      .catch((err: unknown) => {
        if (isCancelled || seq !== requestSeqRef.current) return;
        console.error('Failed to load historical batch members:', err);
        setHistoryError(
          err instanceof Error && err.message
            ? err.message
            : 'No se pudieron cargar los lotes históricos.'
        );
      });

    return () => {
      isCancelled = true;
    };
  }, [loading, error, historyError, missingBatchIdsKey, historyRetryCounter, userId]);

  const members = useMemo(
    () => flattenBatchMembers(batches, membersByBatchId),
    [batches, membersByBatchId]
  );

  const { unloadedOlderBatchCount, unloadedOlderMemberCount, isFullHistoryLoaded } = useMemo(() => {
    const unloadedBatches = batches.filter((batch) => !loadedBatchIds.has(batch.id));
    if (unloadedBatches.length === 0) {
      return {
        unloadedOlderBatchCount: 0,
        unloadedOlderMemberCount: 0,
        isFullHistoryLoaded: true
      };
    }

    let allHaveSummaries = true;
    let totalMembers = 0;
    for (const batch of unloadedBatches) {
      if (batch.summary?.version !== BATCH_SUMMARY_VERSION) {
        allHaveSummaries = false;
        break;
      }
      totalMembers += batch.summary.member_count;
    }

    return {
      unloadedOlderBatchCount: unloadedBatches.length,
      unloadedOlderMemberCount: allHaveSummaries ? totalMembers : null,
      isFullHistoryLoaded: false
    };
  }, [batches, loadedBatchIds]);

  const loadingHistory =
    isManualLoadingAll || (!loading && !error && !historyError && missingBatchIds.length > 0);

  const refresh = useCallback(() => {
    setError(null);
    setHistoryError(null);
    setReloadTrigger((prev) => prev + 1);
  }, []);

  const retryHistoryLoad = useCallback(() => {
    setHistoryError(null);
    setHistoryRetryCounter((prev) => prev + 1);
  }, []);

  const loadAllHistory = useCallback(async (): Promise<ScoutMember[]> => {
    const currentBatches = batchesRef.current;
    const currentMap = membersByBatchIdRef.current;
    const remainingIds = currentBatches
      .map((batch) => batch.id)
      .filter((id) => !currentMap.has(id));

    if (remainingIds.length === 0) {
      return flattenBatchMembers(currentBatches, currentMap);
    }

    const seq = ++requestSeqRef.current;
    setIsManualLoadingAll(true);
    setHistoryError(null);

    try {
      const fetched = await getMembersByBatchIds(remainingIds, userId);
      const nextMap = mergeMembersIntoBatchMap(membersByBatchIdRef.current, remainingIds, fetched);
      if (seq === requestSeqRef.current) {
        membersByBatchIdRef.current = nextMap;
        setMembersByBatchId(nextMap);
      }
      return flattenBatchMembers(batchesRef.current, nextMap);
    } catch (err: unknown) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'No se pudieron cargar los lotes históricos.';
      if (seq === requestSeqRef.current) {
        setHistoryError(message);
      }
      throw err;
    } finally {
      if (seq === requestSeqRef.current) {
        setIsManualLoadingAll(false);
      }
    }
  }, [userId]);

  return {
    batches,
    members,
    hierarchy,
    recognitionTypes,
    loadedBatchIds,
    loading,
    loadingHistory,
    error,
    historyError,
    refresh,
    retryHistoryLoad,
    loadAllHistory,
    unloadedOlderBatchCount,
    unloadedOlderMemberCount,
    isFullHistoryLoaded
  };
}
