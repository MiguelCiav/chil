# Statistics Components

## Overview
Top-level statistics dashboard container and core non-chart UI components (`FilterBar`, `StatisticsDashboard`, and `YoYVariationBadge`). `StatisticsDashboard` consumes `useStatisticsData()` and orchestrates loading, error, filter, and chart/table views starting directly with the regional breakdown.

## Interface
- `FilterBar.tsx:FilterBar`: `React.FC<FilterBarProps>` wrapping `<FilterCard>` to render global search, recognition, region, district, demographic, and date/period filters with custom date inputs and reset action.
- `StatisticsDashboard.tsx:StatisticsDashboard`: `React.FC` consuming `useStatisticsData()` and rendering loading skeletons, error state with retry, header with `"Exportar PDF"` button, `<FilterBar>`, `<HistoricalScopeBar>`, inline `historyError` alerts, and section breakdown cards.
- `YoYVariationBadge.tsx:YoYVariationBadge`: `React.FC<YoYVariationBadgeProps>` rendering a directional badge (`↑`, `↓`, or `=`) for year-over-year `diff` and optional `percentChange`.
- Subdirectories:
  - [`./charts/README.md`](./charts/README.md) — SVG charts, segmented breakdown cards, and geographic/unit summary tables.

## Invariants
- `FilterBar.tsx:FilterBar`: Passes `periodOptions={buildDatePeriodOptions()}` to `<FilterCard>` and `defaultValue: 'recent-2-years'` to `buildCommonFilterBadges` (resetting period badge `onRemove` to `'recent-2-years'`), renders `<Select size="sm">` and `<HierarchyFilterSelects showGroup={false} includeNoAplicaAlways>`, and appends a `'memberType'` (`Demografía`) badge when non-`'all'`.
- `StatisticsDashboard.tsx:StatisticsDashboard`: Enforces mutually exclusive initial states (`loading` -> `error` -> dashboard) while keeping `<FilterBar>` mounted during `loadingHistory` and `historyError` (showing `<HistoricalScopeBar>` and retryable `<ErrorAlert variant="inline">` above breakdown cards); header button is labeled `"Exportar PDF"`.
- `YoYVariationBadge.tsx:YoYVariationBadge`: Branches on `diff > 0` (emerald, `↑`), `diff < 0` (rose, `↓`), or `diff === 0` (slate, `=`, fixed `'0 (0%)'`); percentage text is shown only when `percentChange !== null`.

## Side Effects
- `FilterBar.tsx:FilterBar`: Filter search, dropdowns, dates, and reset button invoke `setFilter` and `resetFilters`.
- `StatisticsDashboard.tsx:StatisticsDashboard`: Calls `useStatisticsData()` for scoped data fetching and filter state; `"Exportar PDF"` calls `getFilterSummaryLabels()` and `exportStatisticsPdf(stats, summary)` to download the PDF; `<HistoricalScopeBar>` invokes `loadAllHistory()` and switches period to `'all'`; error retry buttons invoke `refresh` / `retryHistoryLoad`.
- `YoYVariationBadge.tsx:YoYVariationBadge`: None.

## Verification
- Run: `npm test -- --run`
