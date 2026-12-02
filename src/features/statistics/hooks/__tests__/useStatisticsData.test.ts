import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { determineTargetYears, initialFilterState, useStatisticsData } from '../useStatisticsData';
import * as batchApi from '../../../batches/api';
import * as recognitionApi from '../../../recognitions/api';
import { Batch, ScoutMember, Region, District, ScoutGroup } from '../../../../types';
import { RecognitionType } from '../../../recognitions';

vi.mock('../../../batches/api', () => ({
  getAllBatches: vi.fn(),
  getAllMembers: vi.fn(),
  getMembersByBatchIds: vi.fn(),
  getHierarchyData: vi.fn(),
  getRecognitionBadgeStyle: vi.fn(() => ({
    bg: 'bg-primary/10',
    text: 'text-primary',
    border: 'border-primary/20',
    pillClass: 'bg-primary/10 text-primary border border-primary/20'
  })),
  getRecognitionName: vi.fn((id: string) => id)
}));

vi.mock('../../../recognitions/api', () => ({
  getAllRecognitionTypes: vi.fn()
}));

vi.mock('../../../auth', () => ({
  useAuth: vi.fn(() => ({
    user: { uid: 'test-user-123', email: 'test@scouts.org.ve', displayName: 'Test User' },
    loading: false,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    resetPassword: vi.fn()
  }))
}));
describe('useStatisticsData hook', () => {
  const mockBatches: Batch[] = [
    {
      id: 1,
      comment: 'Lote 1',
      region_id: 1,
      district_id: 10,
      group_id: 100,
      recognition_type: 'sct-wood-badge',
      created_at: '2026-03-10T10:00:00.000Z'
    },
    {
      id: 2,
      comment: 'Lote 2',
      region_id: 2,
      district_id: 20,
      group_id: 200,
      recognition_type: 'sct-promesa',
      created_at: '2025-05-15T12:00:00.000Z'
    }
  ];

  const mockMembers: ScoutMember[] = [
    {
      identity: 'V-1001',
      first_names: 'Juan',
      last_names: 'Perez',
      birth_date: '2010-01-01',
      member_type: 'young',
      status: 'active',
      batch_id: 1
    },
    {
      identity: 'V-1002',
      first_names: 'Luis',
      last_names: 'Gomez',
      birth_date: '1980-05-10',
      member_type: 'adult',
      status: 'exceptional',
      batch_id: 1
    },
    {
      identity: 'V-2001',
      first_names: 'Ana',
      last_names: 'Rodriguez',
      birth_date: '2008-08-20',
      member_type: 'young',
      status: 'active',
      batch_id: 2
    }
  ];

  const mockRegions: Region[] = [
    { id: 1, name: 'Región Capital' },
    { id: 2, name: 'Región Central' }
  ];

  const mockDistricts: District[] = [
    { id: 10, name: 'Distrito Sucre', region_id: 1 },
    { id: 20, name: 'Distrito Valencia', region_id: 2 }
  ];

  const mockGroups: ScoutGroup[] = [
    { id: 100, name: 'Grupo San Luis', district_id: 10 },
    { id: 200, name: 'Grupo Cabriales', district_id: 20 }
  ];

  const mockRecTypes: RecognitionType[] = [
    { id: 'sct-wood-badge', name: 'Insignia de Madera', created_at: '2026-01-01T00:00:00.000Z' },
    { id: 'sct-promesa', name: 'Promesa Scout', created_at: '2026-01-01T00:00:00.000Z' }
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(batchApi.getAllBatches).mockResolvedValue(mockBatches);
    vi.mocked(batchApi.getAllMembers).mockResolvedValue(mockMembers);
    vi.mocked(batchApi.getMembersByBatchIds).mockImplementation(async (batchIds) => {
      const idSet = new Set(batchIds);
      return mockMembers.filter((m) => m.batch_id !== undefined && idSet.has(m.batch_id));
    });
    vi.mocked(batchApi.getHierarchyData).mockResolvedValue({
      regions: mockRegions,
      districts: mockDistricts,
      groups: mockGroups
    });
    vi.mocked(recognitionApi.getAllRecognitionTypes).mockResolvedValue(mockRecTypes);
  });

  it('loads initial data on mount and computes unfiltered stats', async () => {
    const { result } = renderHook(() => useStatisticsData());

    expect(result.current.loading).toBe(true);

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.stats.kpis.totalMembers).toBe(3);
    expect(result.current.stats.kpis.totalBatches).toBe(2);
    expect(result.current.stats.kpis.totalDiplomas).toBe(3);
    expect(result.current.hasActiveFilters).toBe(false);
    expect(result.current.regions).toHaveLength(2);
    expect(result.current.yoyComparison).toBeDefined();
    expect(result.current.hasPreviousYearData).toBe(true);
    expect(result.current.yoyComparison?.currentYear).toBe(2026);
    expect(result.current.yoyComparison?.previousYear).toBe(2025);
  });


  it('filters data reactively by recognition type', async () => {
    const { result } = renderHook(() => useStatisticsData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    act(() => {
      result.current.setFilter('recognitionId', 'sct-wood-badge');
    });

    expect(result.current.hasActiveFilters).toBe(true);
    expect(result.current.stats.filteredBatchesCount).toBe(1);
    expect(result.current.stats.filteredMembersCount).toBe(2);
    expect(result.current.stats.kpis.totalDiplomas).toBe(2);
  });

  it('filters data reactively by region and updates availableDistricts', async () => {
    const { result } = renderHook(() => useStatisticsData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    act(() => {
      result.current.setFilter('regionId', '1');
    });

    expect(result.current.availableDistricts).toHaveLength(1);
    expect(result.current.availableDistricts[0].id).toBe(10);
    expect(result.current.stats.filteredMembersCount).toBe(2);
  });

  it('resets districtId when regionId is cleared', async () => {
    const { result } = renderHook(() => useStatisticsData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    act(() => {
      result.current.setFilter('regionId', '1');
      result.current.setFilter('districtId', '10');
    });

    expect(result.current.filters.districtId).toBe('10');

    act(() => {
      result.current.setFilter('regionId', '');
    });

    expect(result.current.filters.districtId).toBe('');
  });

  it('filters data by memberType and period', async () => {
    const { result } = renderHook(() => useStatisticsData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    act(() => {
      result.current.setFilter('memberType', 'young');
    });

    expect(result.current.stats.filteredMembersCount).toBe(2);

    act(() => {
      result.current.setFilter('period', 'custom');
      result.current.setFilter('startDate', '2026-01-01');
      result.current.setFilter('endDate', '2026-12-31');
    });

    // In 2026, there is batch 1 (with 1 young member)
    expect(result.current.stats.filteredMembersCount).toBe(1);
  });

  it('resets all filters on resetFilters', async () => {
    const { result } = renderHook(() => useStatisticsData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    act(() => {
      result.current.setFilter('recognitionId', 'sct-wood-badge');
      result.current.setFilter('regionId', '1');
    });

    expect(result.current.hasActiveFilters).toBe(true);

    act(() => {
      result.current.resetFilters();
    });

    expect(result.current.hasActiveFilters).toBe(false);
    expect(result.current.filters.recognitionId).toBe('');
    expect(result.current.filters.regionId).toBe('');
    expect(result.current.stats.filteredMembersCount).toBe(3);
  });

  it('generates accurate filter summary labels', async () => {
    const { result } = renderHook(() => useStatisticsData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    act(() => {
      result.current.setFilter('period', 'this-year');
      result.current.setFilter('recognitionId', 'sct-wood-badge');
      result.current.setFilter('regionId', '1');
      result.current.setFilter('districtId', '10');
      result.current.setFilter('memberType', 'young');
    });

    const summary = result.current.getFilterSummaryLabels();
    expect(summary.periodLabel).toBe('Este Año');
    expect(summary.recognitionLabel).toBe('Insignia de Madera');
    expect(summary.regionLabel).toBe('Región Capital');
    expect(summary.districtLabel).toBe('Distrito Sucre');
    expect(summary.memberTypeLabel).toBe('Jóvenes');
  });

  it('handles data load error gracefully', async () => {
    vi.mocked(batchApi.getAllBatches).mockRejectedValueOnce(new Error('Firestore network error'));

    const { result } = renderHook(() => useStatisticsData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.error).toBe('Firestore network error');
  });

  it('correctly attributes mixed batch members to their resolved region and district', async () => {
    const mixedBatches: Batch[] = [
      {
        id: 99,
        comment: 'Lote Mixto',
        region_id: 0,
        district_id: 0,
        group_id: 0,
        recognition_type: 'sct-wood-badge',
        created_at: '2026-03-10T10:00:00.000Z'
      }
    ];

    const mixedMembers: ScoutMember[] = [
      {
        identity: 'V-9001',
        first_names: 'Carlos',
        last_names: 'Mendoza',
        birth_date: '2010-01-01',
        group_id: 100, // Belongs to District 10 (Sucre) -> Region 1 (Capital)
        member_type: 'young',
        status: 'active',
        batch_id: 99
      },
      {
        identity: 'V-9002',
        first_names: 'Elena',
        last_names: 'Blanco',
        birth_date: '2011-05-15',
        group_id: 200, // Belongs to District 20 (Valencia) -> Region 2 (Central)
        member_type: 'young',
        status: 'active',
        batch_id: 99
      }
    ];

    vi.mocked(batchApi.getAllBatches).mockResolvedValue(mixedBatches);
    vi.mocked(batchApi.getMembersByBatchIds).mockResolvedValue(mixedMembers);

    const { result } = renderHook(() => useStatisticsData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    // Unfiltered: both members should be counted across 2 regions and 2 groups
    expect(result.current.stats.filteredMembersCount).toBe(2);
    expect(result.current.stats.geographic.regions).toHaveLength(2);
    expect(result.current.stats.geographic.groups).toHaveLength(2);

    // Filter by Region 1 (Capital)
    act(() => {
      result.current.setFilter('regionId', '1');
    });

    // Only Carlos (group 100 in Region 1) should remain, despite batch having region_id: 0
    expect(result.current.stats.filteredMembersCount).toBe(1);
    expect(result.current.stats.geographic.regions).toHaveLength(1);
    expect(result.current.stats.geographic.regions[0].id).toBe(1);
    expect(result.current.stats.geographic.groups).toHaveLength(1);
    expect(result.current.stats.geographic.groups?.[0].id).toBe(100);
  });

  it('supports filtering by "nacional" and "0" (No aplica), excludes batches whose members moved to another region, and formats summary labels', async () => {
    const batchesWithStaleHeader: Batch[] = [
      {
        id: 301,
        comment: 'Header says Region 1 but member moved to Region 2',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge',
        created_at: '2026-03-10T10:00:00.000Z'
      },
      {
        id: 302,
        comment: 'Nacional & No Scout Batch',
        region_id: 0,
        district_id: 0,
        group_id: 0,
        recognition_type: 'sct-promesa',
        created_at: '2026-04-10T10:00:00.000Z'
      }
    ];
    const membersWithOverrides: ScoutMember[] = [
      {
        identity: 'V-301',
        first_names: 'Reassigned',
        last_names: 'Member',
        birth_date: '2010-01-01',
        region_id: 2,
        district_id: 20,
        group_id: 200,
        member_type: 'young',
        status: 'active',
        batch_id: 301
      },
      {
        identity: 'V-302',
        first_names: 'Institucional',
        last_names: 'Nacional',
        birth_date: '1980-01-01',
        unit: 'institucional',
        region_id: 0,
        district_id: 0,
        group_id: 0,
        member_type: 'adult',
        status: 'active',
        batch_id: 302
      },
      {
        identity: 'V-303',
        first_names: 'Externo',
        last_names: 'NoScout',
        birth_date: '1985-01-01',
        unit: 'no_scout',
        region_id: 0,
        district_id: 0,
        group_id: 0,
        member_type: 'adult',
        status: 'active',
        batch_id: 302
      }
    ];

    vi.mocked(batchApi.getAllBatches).mockResolvedValue(batchesWithStaleHeader);
    vi.mocked(batchApi.getMembersByBatchIds).mockResolvedValue(membersWithOverrides);

    const { result } = renderHook(() => useStatisticsData());
    await waitFor(() => expect(result.current.loading).toBe(false));

    // 1. Filter by Region 1 -> 0 members AND 0 batches (batch 301 header is ignored because its member is in Region 2)
    act(() => {
      result.current.setFilter('regionId', '1');
    });
    expect(result.current.stats.filteredMembersCount).toBe(0);
    expect(result.current.stats.filteredBatchesCount).toBe(0);

    // 2. Filter by Region = 'nacional' -> matches V-302
    act(() => {
      result.current.setFilter('regionId', 'nacional');
    });
    expect(result.current.stats.filteredMembersCount).toBe(1);
    expect(result.current.stats.filteredBatchesCount).toBe(1);
    expect(result.current.availableDistricts).toEqual([]);
    expect(result.current.getFilterSummaryLabels().regionLabel).toBe('Nacional');

    // 3. Filter by Region = '0' (No aplica) -> matches V-303 (no_scout), excludes V-302 (Nacional)
    act(() => {
      result.current.setFilter('regionId', '0');
      result.current.setFilter('districtId', '0');
    });
    expect(result.current.stats.filteredMembersCount).toBe(1);
    expect(result.current.getFilterSummaryLabels().regionLabel).toBe('No aplica');
    expect(result.current.getFilterSummaryLabels().districtLabel).toBe('No aplica');
  });

  it('filters reactively by searchTerm across member, batch, recognition, and territory fields', async () => {
    const { result } = renderHook(() => useStatisticsData());
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => {
      result.current.setFilter('searchTerm', 'Valencia');
    });

    expect(result.current.hasActiveFilters).toBe(true);
    expect(result.current.stats.filteredMembersCount).toBe(1);
    expect(result.current.stats.filteredBatchesCount).toBe(1);
    expect(result.current.getFilterSummaryLabels().searchLabel).toBe('Valencia');

    act(() => {
      result.current.resetFilters();
    });

    expect(result.current.hasActiveFilters).toBe(false);
    expect(result.current.filters.searchTerm).toBe('');
    expect(result.current.stats.filteredMembersCount).toBe(3);
  });

  it('excludes pending members from all statistics datasets and YoY comparisons', async () => {
    vi.mocked(batchApi.getMembersByBatchIds).mockResolvedValue([
      ...mockMembers,
      {
        identity: 'V-9991',
        first_names: 'Pendiente',
        last_names: 'Joven',
        birth_date: '2011-01-01',
        member_type: 'young',
        status: 'pending',
        batch_id: 1
      },
      {
        identity: 'V-9992',
        first_names: 'Pendiente',
        last_names: 'Adulto',
        birth_date: '1985-01-01',
        member_type: 'adult',
        status: 'pending',
        batch_id: 2
      }
    ]);

    const { result } = renderHook(() => useStatisticsData());
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Only the 3 verified members (2 in 2026 + 1 in 2025) are counted everywhere
    expect(result.current.stats.kpis.totalDiplomas).toBe(3);
    expect(result.current.stats.demographics.totalCount).toBe(3);
    expect(result.current.stats.demographics.youngCount).toBe(2);
    expect(result.current.stats.demographics.adultCount).toBe(1);
    expect(result.current.stats.unitDistribution.totalCount).toBe(3);
    expect(result.current.yoyComparison.totalDiplomas.current).toBe(2);
    expect(result.current.yoyComparison.totalDiplomas.previous).toBe(1);
    expect(result.current.yoyComparison.demographics.total.current).toBe(2);
    expect(result.current.yoyComparison.demographics.total.previous).toBe(1);
    expect(result.current.yoyComparison.groups).toHaveLength(2);
  });

  it('defaults to recent-2-years, pins determineTargetYears, parses local custom startDate, and skips older batches', async () => {
    const olderBatch: Batch = {
      id: 3,
      comment: 'Lote 2022',
      region_id: 1,
      district_id: 10,
      group_id: 100,
      recognition_type: 'sct-wood-badge',
      created_at: '2022-04-10T10:00:00.000Z'
    };
    const olderMember: ScoutMember = {
      identity: 'V-3001',
      first_names: 'Viejo',
      last_names: 'Scout',
      birth_date: '2000-01-01',
      member_type: 'adult',
      status: 'active',
      batch_id: 3
    };
    const allBatches = [...mockBatches, olderBatch];
    const allMembers = [...mockMembers, olderMember];
    vi.mocked(batchApi.getAllBatches).mockResolvedValue(allBatches);
    vi.mocked(batchApi.getMembersByBatchIds).mockImplementation(async (ids) => {
      const idSet = new Set(ids);
      return allMembers.filter((m) => m.batch_id !== undefined && idSet.has(m.batch_id));
    });

    const { result } = renderHook(() => useStatisticsData());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.filters.period).toBe('recent-2-years');
    expect(batchApi.getAllMembers).not.toHaveBeenCalled();
    expect(batchApi.getMembersByBatchIds).toHaveBeenCalledWith([1, 2], 'test-user-123');
    expect(result.current.unloadedOlderBatchCount).toBe(1);
    expect(result.current.isFullHistoryLoaded).toBe(false);
    expect(result.current.getFilterSummaryLabels().periodLabel).toMatch(/Últimos 2 años/);

    // Custom endDate-only does not trigger loading older batches
    act(() => {
      result.current.setFilter('period', 'custom');
      result.current.setFilter('endDate', '2026-06-30');
    });
    expect(batchApi.getMembersByBatchIds).toHaveBeenCalledTimes(1);

    // determineTargetYears fixes UTC shift on '2025-01-01' and pins relative periods
    const fixedNow = new Date(2026, 0, 10);
    expect(
      determineTargetYears([olderBatch], { ...initialFilterState, period: 'recent-2-years' }, fixedNow)
    ).toEqual({ currentYear: 2026, previousYear: 2025 });
    expect(
      determineTargetYears(
        [olderBatch],
        { ...initialFilterState, period: 'custom', startDate: '2025-01-01' },
        fixedNow
      )
    ).toEqual({ currentYear: 2025, previousYear: 2024 });
    expect(
      determineTargetYears([olderBatch], { ...initialFilterState, period: 'all' }, fixedNow)
    ).toEqual({ currentYear: 2022, previousYear: 2021 });
  });
});
