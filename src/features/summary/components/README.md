# Summary Components

## Overview
Implements `SummaryView`, the consolidated recognition summary table with multi-criteria filtering (search, recognition type, cascading territory, unit, member type, status, and date ranges), pagination, and CSV/Excel export.

## Interface
- `SummaryView.tsx:MemberTypeFilter`: Union type `'all' | 'young' | 'adult'`.
- `SummaryView.tsx:RegistryStatusFilter`: Union type `'all' | 'active' | 'pending' | 'exceptional'`.
- `SummaryView.tsx:DatePeriodFilter`: Re-exported union type `'recent-2-years' | 'all' | 'this-year' | 'this-month' | 'last-30' | 'last-90' | 'custom'`.
- `SummaryView.tsx:SummaryFilterOptions`: Interface for `getFilteredSummaryRows` filter inputs.
- `SummaryView.tsx:SummaryView`: Named export `React.FC` rendering the consolidated summary page.
- `SummaryView.tsx:default`: Default export of `SummaryView`.
- `FullHistoryExportModal.tsx:FullHistoryExportModalProps`, `FullHistoryExportModal.tsx:FullHistoryExportModal`: 2-choice export modal shown when clicking `"Exportar todo"` while older historical batches remain unloaded.

## Invariants
- `SummaryView.tsx:SummaryView`: Consumes `useScopedMembersData` (`selectBatchIdsForPeriod`) with default `selectedDatePeriod: 'recent-2-years'`; passes `periodOptions={buildDatePeriodOptions()}` to `<FilterCard>` and `defaultValue: 'recent-2-years'` to `buildCommonFilterBadges`; renders `<HistoricalScopeBar>` above the table and inline `historyError` alerts without unmounting `<FilterCard>`; offers `"Buscar en todo el histórico"` in empty table state when `unloadedOlderBatchCount > 0`.
- `SummaryView.tsx:SummaryView`: Disables `"Exportar todo"` when `batches.length === 0`; exports immediately when `unloadedOlderBatchCount === 0`, otherwise opens `FullHistoryExportModal` (Button 1 exports loaded rows with 0 extra reads; Button 2 awaits `loadAllHistory()`, builds rows directly from the returned member array via `buildSummaryRows` avoiding stale closures, and switches period to `'all'`); includes active scope in `"Exportar filtrados"` toast when older batches remain unloaded.
- `SummaryView.tsx:SummaryView`: Aggregates `members` joined with `batches` (`batchMap`), `recognitionTypes` (matched by `id` or case-insensitive `name`, falling back to `getRecognitionName`), and hierarchy resolved via `resolveMemberHierarchy`; renders 13 `SUMMARY_COLUMNS` (`FECHA`, `LOTE`, `RECONOCIMIENTO`, `CÉDULA`, `NOMBRE`, `APELLIDO`, `UNIDAD`, `TIPO`, `ESTATUS`, `CÓDIGO REC.`, `REGIÓN`, `DISTRITO`, `GRUPO`) with `@tanstack/react-table` (`pageSize = 25`).

## Side Effects
- `SummaryView.tsx:SummaryView`: Delegates Phase 1 catalog loading and Phase 2 delta member loading (`getMembersByBatchIds`) to `useScopedMembersData`, renders retryable `<ErrorAlert variant="inline">` banners for initial or historical load errors, triggers CSV downloads via `exportToExcel`, and manages `4000ms` `setTimeout` toast timers (`toastTimeoutRef`).

## Verification
- Run: `npm test -- --run`
