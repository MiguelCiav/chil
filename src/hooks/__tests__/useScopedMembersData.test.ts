import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useScopedMembersData } from '../useScopedMembersData';
import * as batchApi from '../../features/batches/api';
import * as recognitionApi from '../../features/recognitions/api';
import { Batch, BATCH_SUMMARY_VERSION, ScoutMember } from '../../types';

vi.mock('../../features/batches/api', () => ({
  getAllBatches: vi.fn(),
  getHierarchyData: vi.fn(),
  getMembersByBatchIds: vi.fn()
}));

vi.mock('../../features/recognitions/api', () => ({
  getAllRecognitionTypes: vi.fn()
}));

function makeBatch(id: number, year: number, memberCount?: number): Batch {
  return {
    id,
    comment: `Lote ${id}`,
    region_id: 1,
    district_id: 10,
    group_id: 100,
    recognition_type: 'sct-go-solar',
    created_at: `${year}-05-10T12:00:00.000Z`,
    ...(memberCount !== undefined
      ? {
          summary: {
            version: BATCH_SUMMARY_VERSION,
            member_count: memberCount,
            pending_count: 0,
            eligible_count: memberCount,
            region_keys: ['1'],
            district_keys: ['10'],
            group_keys: ['100']
          }
        }
      : {})
  };
}

function makeMember(batchId: number, identity: string): ScoutMember {
  return {
    identity,
    first_names: `Scout ${identity}`,
    last_names: 'Test',
    birth_date: '2010-01-01',
    member_type: 'young',
    status: 'active',
    batch_id: batchId
  };
}

describe('useScopedMembersData hook', () => {
  const mockHierarchy = {
    regions: [{ id: 1, name: 'Región Capital' }],
    districts: [{ id: 10, name: 'Distrito Sucre', region_id: 1 }],
    groups: [{ id: 100, name: 'Grupo San Luis', district_id: 10 }]
  };
  const mockRecTypes = [
    { id: 'sct-go-solar', name: 'Go Solar', created_at: '2026-01-01T00:00:00.000Z' }
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(batchApi.getHierarchyData).mockResolvedValue(mockHierarchy);
    vi.mocked(recognitionApi.getAllRecognitionTypes).mockResolvedValue(mockRecTypes);
  });

  it('loads Phase 1 catalogs and Phase 2 initial scoped members, computing unloaded counts', async () => {
    const batches = [makeBatch(1, 2026, 2), makeBatch(2, 2023, 5), makeBatch(3, 2022, 3)];
    vi.mocked(batchApi.getAllBatches).mockResolvedValue(batches);
    vi.mocked(batchApi.getMembersByBatchIds).mockResolvedValue([
      makeMember(1, 'V-1'),
      makeMember(1, 'V-2')
    ]);

    const { result } = renderHook(() =>
      useScopedMembersData({ userId: 'uid-1', requiredBatchIds: [1] })
    );

    expect(result.current.loading).toBe(true);

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(batchApi.getMembersByBatchIds).toHaveBeenCalledTimes(1);
    expect(batchApi.getMembersByBatchIds).toHaveBeenCalledWith([1], 'uid-1');
    expect(result.current.batches).toHaveLength(3);
    expect(result.current.members).toHaveLength(2);
    expect(result.current.loadedBatchIds.has(1)).toBe(true);
    expect(result.current.unloadedOlderBatchCount).toBe(2);
    expect(result.current.unloadedOlderMemberCount).toBe(8);
    expect(result.current.isFullHistoryLoaded).toBe(false);
  });

  it('returns null for unloadedOlderMemberCount if any unloaded batch lacks a v1 summary', async () => {
    const batches = [makeBatch(1, 2026, 2), makeBatch(2, 2023, 5), makeBatch(3, 2022)];
    vi.mocked(batchApi.getAllBatches).mockResolvedValue(batches);
    vi.mocked(batchApi.getMembersByBatchIds).mockResolvedValue([makeMember(1, 'V-1')]);

    const { result } = renderHook(() =>
      useScopedMembersData({ userId: 'uid-1', requiredBatchIds: [1] })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.unloadedOlderBatchCount).toBe(2);
    expect(result.current.unloadedOlderMemberCount).toBeNull();
  });

  it('monotonically accumulates missing batch IDs when scope expands and does not re-fetch on shrink', async () => {
    const batches = [makeBatch(1, 2026, 1), makeBatch(2, 2023, 1)];
    vi.mocked(batchApi.getAllBatches).mockResolvedValue(batches);
    vi.mocked(batchApi.getMembersByBatchIds)
      .mockResolvedValueOnce([makeMember(1, 'V-1')])
      .mockResolvedValueOnce([makeMember(2, 'V-2')]);

    const { result, rerender } = renderHook(
      ({ ids }: { ids: number[] }) =>
        useScopedMembersData({ userId: 'uid-1', requiredBatchIds: ids }),
      { initialProps: { ids: [1] } }
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.members).toHaveLength(1);

    rerender({ ids: [1, 2] });
    await waitFor(() => expect(result.current.isFullHistoryLoaded).toBe(true));

    expect(batchApi.getMembersByBatchIds).toHaveBeenCalledTimes(2);
    expect(batchApi.getMembersByBatchIds).toHaveBeenLastCalledWith([2], 'uid-1');
    expect(result.current.members).toHaveLength(2);
    expect(result.current.unloadedOlderBatchCount).toBe(0);
    expect(result.current.unloadedOlderMemberCount).toBe(0);

    // Shrinking requiredBatchIds does not drop loaded members or re-fetch
    rerender({ ids: [1] });
    expect(result.current.members).toHaveLength(2);
    expect(batchApi.getMembersByBatchIds).toHaveBeenCalledTimes(2);
  });

  it('guards against out-of-order responses with request-sequence cancellation', async () => {
    const batches = [makeBatch(1, 2026, 1), makeBatch(2, 2024, 1), makeBatch(3, 2023, 1)];
    vi.mocked(batchApi.getAllBatches).mockResolvedValue(batches);

    let resolveFirstDelta!: (val: ScoutMember[]) => void;
    let resolveSecondDelta!: (val: ScoutMember[]) => void;

    vi.mocked(batchApi.getMembersByBatchIds)
      .mockResolvedValueOnce([makeMember(1, 'V-1')])
      .mockImplementationOnce(
        () =>
          new Promise<ScoutMember[]>((resolve) => {
            resolveFirstDelta = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<ScoutMember[]>((resolve) => {
            resolveSecondDelta = resolve;
          })
      );

    const { result, rerender } = renderHook(
      ({ ids }: { ids: number[] }) =>
        useScopedMembersData({ userId: 'uid-1', requiredBatchIds: ids }),
      { initialProps: { ids: [1] } }
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    // Request 1: expand to [1, 2]
    rerender({ ids: [1, 2] });
    await waitFor(() => expect(batchApi.getMembersByBatchIds).toHaveBeenCalledTimes(2));

    // Request 2: before Request 1 finishes, expand to [1, 2, 3]
    rerender({ ids: [1, 2, 3] });
    await waitFor(() => expect(batchApi.getMembersByBatchIds).toHaveBeenCalledTimes(3));

    // Resolve Request 2 first with authoritative data for batches 2 & 3
    await act(async () => {
      resolveSecondDelta([makeMember(2, 'V-2-FRESH'), makeMember(3, 'V-3-FRESH')]);
    });

    await waitFor(() => expect(result.current.isFullHistoryLoaded).toBe(true));

    // Resolve stale Request 1 late with conflicting data — must be ignored
    await act(async () => {
      resolveFirstDelta([makeMember(2, 'V-2-STALE')]);
    });

    expect(result.current.members.map((m) => m.identity)).toEqual([
      'V-1',
      'V-2-FRESH',
      'V-3-FRESH'
    ]);
  });

  it('isolates historyError from initial error and supports retryHistoryLoad and loadAllHistory', async () => {
    const batches = [makeBatch(1, 2026, 1), makeBatch(2, 2022, 1)];
    vi.mocked(batchApi.getAllBatches).mockResolvedValue(batches);
    vi.mocked(batchApi.getMembersByBatchIds)
      .mockResolvedValueOnce([makeMember(1, 'V-1')])
      .mockRejectedValueOnce(new Error('Historical read failed'))
      .mockResolvedValueOnce([makeMember(2, 'V-2')]);

    const { result, rerender } = renderHook(
      ({ ids }: { ids: number[] }) =>
        useScopedMembersData({ userId: 'uid-1', requiredBatchIds: ids }),
      { initialProps: { ids: [1] } }
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    rerender({ ids: [1, 2] });
    await waitFor(() => {
      expect(result.current.historyError).toBe('Historical read failed');
    });
    expect(result.current.error).toBeNull();
    expect(result.current.loadingHistory).toBe(false);

    act(() => {
      result.current.retryHistoryLoad();
    });

    await waitFor(() => {
      expect(result.current.historyError).toBeNull();
      expect(result.current.isFullHistoryLoaded).toBe(true);
    });
    expect(result.current.members.map((m) => m.identity)).toEqual(['V-1', 'V-2']);

    // loadAllHistory when already loaded returns all members with 0 extra fetches
    let returned: ScoutMember[] = [];
    await act(async () => {
      returned = await result.current.loadAllHistory();
    });
    expect(returned.map((m) => m.identity)).toEqual(['V-1', 'V-2']);
    expect(batchApi.getMembersByBatchIds).toHaveBeenCalledTimes(3);
  });

  it('loadAllHistory fetches all remaining batches and returns complete deduplicated members directly', async () => {
    const batches = [makeBatch(1, 2026, 1), makeBatch(2, 2022, 1), makeBatch(3, 2021, 0)];
    vi.mocked(batchApi.getAllBatches).mockResolvedValue(batches);
    vi.mocked(batchApi.getMembersByBatchIds)
      .mockResolvedValueOnce([makeMember(1, 'V-1')])
      .mockResolvedValueOnce([makeMember(2, 'V-2')]);

    const { result } = renderHook(() =>
      useScopedMembersData({ userId: 'uid-1', requiredBatchIds: [1] })
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    let allMembers: ScoutMember[] = [];
    await act(async () => {
      allMembers = await result.current.loadAllHistory();
    });

    expect(batchApi.getMembersByBatchIds).toHaveBeenLastCalledWith([2, 3], 'uid-1');
    expect(allMembers.map((m) => m.identity)).toEqual(['V-1', 'V-2']);
    expect(result.current.isFullHistoryLoaded).toBe(true);
    expect(result.current.unloadedOlderBatchCount).toBe(0);
  });
});
