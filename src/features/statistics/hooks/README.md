# Statistics Hooks

## Overview
Provides `useStatisticsData` for loading and reactively filtering batches, members, hierarchy, and recognition types, along with pure helpers for date/territory/member filtering, available district derivation, YoY target-year calculation, and filter summary labels.

## Interface
- `useStatisticsData.ts:initialFilterState`: Constant `StatisticsFilterState` default object.
- `useStatisticsData.ts:buildAvailableDistricts`: `(districts: District[], regionId?: string) => District[]`.
- `useStatisticsData.ts:filterBatchesByCriteria`: `(batches: Batch[], filters: StatisticsFilterState, filteredMembers?: ScoutMember[]) => Batch[]`.
- `useStatisticsData.ts:filterMembersByCriteria`: `(members: ScoutMember[], batchMap: Map<number, Batch>, filters: StatisticsFilterState, groups?: ScoutGroup[], districts?: District[], regions?: Region[], recognitionTypes?: RecognitionType[]) => ScoutMember[]`.
- `useStatisticsData.ts:determineTargetYears`: `(batches: Batch[], filters: StatisticsFilterState, now?: Date) => { currentYear: number; previousYear: number }`.
- `useStatisticsData.ts:StatisticsLookupContext`: Interface `{ groups?: ScoutGroup[]; districts?: District[]; regions?: Region[]; recognitionTypes?: RecognitionType[] }`.
- `useStatisticsData.ts:extractYearBatches`: `(allBatches: Batch[], year: number, filters?: StatisticsFilterState, members?: ScoutMember[], context?: StatisticsLookupContext) => Batch[]`.
- `useStatisticsData.ts:extractYearMembers`: `(members: ScoutMember[], yearBatchIds: Set<number>, filters?: StatisticsFilterState | string, batchMap?: Map<number, Batch>, context?: StatisticsLookupContext) => ScoutMember[]`.
- `useStatisticsData.ts:buildFilterSummaryLabels`: `(filters: StatisticsFilterState, recognitionTypes: RecognitionType[], regions: Region[], districts: District[]) => FilterSummaryLabels`.
- `useStatisticsData.ts:ComputeFilteredStatisticsParams`: Interface for `computeFilteredStatisticsDataset` inputs.
- `useStatisticsData.ts:computeFilteredStatisticsDataset`: `(params: ComputeFilteredStatisticsParams) => { dataset, yoyComparison }`.
- `useStatisticsData.ts:useStatisticsData`: Hook returning `{ stats, yoyComparison, hasPreviousYearData, filters, setFilter, resetFilters, hasActiveFilters, loading, loadingHistory, error, historyError, refresh, retryHistoryLoad, loadAllHistory, unloadedOlderBatchCount, unloadedOlderMemberCount, isFullHistoryLoaded, loadedBatchCount, totalBatchCount, regions, districts, availableDistricts, groups, recognitionTypes, getFilterSummaryLabels }`.

## Invariants
- `useStatisticsData.ts:initialFilterState & useStatisticsData`: `initialFilterState` sets `period: 'recent-2-years'` (neutral baseline in `hasActiveFilters`). `useStatisticsData` consumes `useScopedMembersData` with `selectRequiredBatchIds` unioning `selectBatchIdsForPeriod(...)` and YoY `{ currentYear, previousYear }` batches (skipping older-year union when `period === 'recent-2-years'` and account has 0 recent batches).
- `useStatisticsData.ts:useStatisticsData`: `setFilter` clears `next.districtId = ''` when `key === 'regionId' && value === ''`; `hasActiveFilters` treats `period !== 'recent-2-years'` as active alongside search/dates/recognition/territory/memberType.
- `useStatisticsData.ts:buildAvailableDistricts`: Excludes `d.id === 0` and `isNoAplicaDistrict(d)`; returns all valid districts when `!regionId`; returns `[]` when `regionId === 'nacional' || regionId === '0'`; otherwise filters by `String(d.region_id) === regionId`.
- `useStatisticsData.ts:filterBatchesByCriteria & filterMembersByCriteria`: Uses shared `matchesDateRange` (`src/utils/datePeriod.ts`). Territory filtering resolves via `resolveMemberHierarchy` (`'nacional'` requires `isNationalInstitutional === true`; `'0'` requires `regionId === 0 && !isNationalInstitutional`; `districtId === '0'` requires `districtId === 0`).
- `useStatisticsData.ts:determineTargetYears, buildFilterSummaryLabels, extractYearBatches & extractYearMembers`: `determineTargetYears` pins `'recent-2-years'`, `'this-year'`, `'this-month'`, `'last-30'`, and `'last-90'` to `{ now.getFullYear(), now.getFullYear() - 1 }`, parses valid custom `startDate` via local `${startDate}T00:00:00.000` (falling back to `now.getFullYear()` on empty/malformed `startDate`), and falls back to `Math.max(...allBatchYears)` only when `period === 'all'`. `buildFilterSummaryLabels` emits `getRecentTwoYearsLabel()` for `'recent-2-years'` and `'Todo el histórico'` for `'all'`.

## Side Effects
- `useStatisticsData.ts:useStatisticsData`: Delegates Phase 1 catalog loading and Phase 2 scoped delta member loading (`getMembersByBatchIds`) to `src/hooks/useScopedMembersData.ts`.

## Verification
- Run: `npm test -- --run`
