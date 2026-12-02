# Statistics Feature Blueprint

## System Overview
The `statistics` feature subsystem aggregates recognition batch and member records into interactive analytics: multi-criteria date, recognition, territory, and demographic filtering (`useStatisticsData`), Year-over-Year (YoY) comparison metrics (`statsCalculators.ts`), interactive SVG charts and summary tables (`components/`), and A4 portrait executive PDF report generation (`statsPdfExport.ts`).

## Local Interface & Invariants
- **Public Barrel (`index.ts`)**:
  - `index.ts:*` re-exports `./types`, `./utils/statsCalculators`, `./utils/statsPdfExport`, `./hooks/useStatisticsData`, `./components/StatisticsDashboard`, `./components/FilterBar`, `./components/charts/MonthlyTrendChart`, `./components/charts/DemographicsDonut`, `./components/charts/RegionSummaryTable`, `./components/charts/DistrictSummaryTable`, `./components/charts/GroupSummaryTable`, `./components/charts/UnitDistributionCard`, and `./components/YoYVariationBadge`.
  - **Invariants**: None (pure barrel re-export module).
  - **Side Effects**: None.

## Subdirectories & System Boundaries
- **Components**: [`./components/README.md`](./components/README.md) — Dashboard container (`StatisticsDashboard`), `FilterBar`, `YoYVariationBadge`, and nested visualizations ([`./components/charts/README.md`](./components/charts/README.md)).
- **Hooks**: [`./hooks/README.md`](./hooks/README.md) — `useStatisticsData` reactive data loader/filter hook and pure filtering/YoY year helpers.
- **Types**: [`./types/README.md`](./types/README.md) — Filter, KPI, chart, breakdown, YoY, and `StatisticsDataset` TypeScript interfaces.
- **Utils**: [`./utils/README.md`](./utils/README.md) — Statistical/YoY aggregators (`statsCalculators.ts`) and A4 portrait PDF export (`statsPdfExport.ts`).
- **Shared Cross-Feature Hooks, Resolver & UI (`../../hooks/useScopedMembersData.ts`, `../../utils/memberHierarchy.ts`, `../../utils/datePeriod.ts`, `../../domain/components/`)**: Two-phase scoped member loader (`useScopedMembersData`), canonical member-first hierarchy resolver (`resolveMemberHierarchy` and `ResolvedMemberHierarchy` re-exported by `statsCalculators.ts`; `isNoAplicaDistrict` and `getAvailableDistricts` imported directly by `hooks/useStatisticsData.ts`), calendar date helpers (`selectBatchIdsForPeriod`, `matchesDateRange`, `buildDatePeriodOptions`), and shared filter/scope UI (`FilterCard`, `HierarchyFilterSelects`, `buildCommonFilterBadges`, `HistoricalScopeBar`).

## Global Invariants
- **Calendar 2-Year Scoping & Territory Attribution**: `useStatisticsData` defaults to `'recent-2-years'` (loading only in-scope + YoY target-year batches via `useScopedMembersData`, skipping older-year unions when an account has 0 recent batches); `statsCalculators.ts` and `useStatisticsData.ts` resolve member territory via `resolveMemberHierarchy` (`isNationalInstitutional` -> `'nacional'` / `'Nacional'`; numeric regions/districts/groups require `id > 0`), and `FilterBar`/`buildAvailableDistricts` exclude `id === 0` and `isNoAplicaDistrict(d)` from dynamic lists while exposing `'nacional'` / `'0'` (`'No aplica'`) options where applicable.
- **YoY Gating & Metric Rules**: `determineTargetYears` pins `'recent-2-years'`, `'this-year'`, `'this-month'`, `'last-30'`, and `'last-90'` to `{ now.getFullYear(), now.getFullYear() - 1 }`, parses custom `startDate` at local midnight (`T00:00:00.000`), keeps `endDate`-only ranges scoped, and falls back to `Math.max(...allBatchYears)` only for `'all'`. YoY views activate strictly when `Boolean(yoy?.hasPreviousYearData)` is `true` (verified `previousMembers.length > 0`); `useStatisticsData` and `calculateYoYComparison` count only verified/delivered recognitions (`'active' | 'exceptional'`, excluding `'pending'`), and `calculatePercentChange` returns `null` when `previous === 0 && current !== 0`.
- **Chart & PDF Presentation Guards**: `StatisticsDashboard` exposes `"Exportar PDF"` (printing the active period label in the PDF header); chart/table components do not memoize or re-sort input arrays, truncate list views at `5` items behind a `showAll` toggle, and floor `maxCount` at `1` (monthly chart `maxVal` at `5`); `statsPdfExport.ts` truncates long labels to fixed lengths and paginates at `currentY + requiredSpace > 279` mm.

## Global Side Effects
- **Firestore / Cross-Feature Reads**: `useStatisticsData` delegates Phase 1 catalog reads (`getAllBatches`, `getHierarchyData`, `getAllRecognitionTypes`) and Phase 2 scoped delta reads (`getMembersByBatchIds`) to `src/hooks/useScopedMembersData.ts` (never calling `getAllMembers`).
- **PDF Export & Logging**: `exportStatisticsPdf` instantiates `jsPDF` (A4 portrait) and triggers a file download via `doc.save(fileName)`; `useStatisticsData` logs fetch failures via `console.error`.

## System Verification
- Run: `npm test -- --run`
