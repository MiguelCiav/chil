# Summary Feature Blueprint

## System Overview
The `summary` feature subsystem provides a consolidated, searchable, and filterable master table (`SummaryView`) of all issued recognition records across batches, with cascading Scout territory filters, TanStack Table pagination, and UTF-8 CSV/Excel export (`excelExport.ts`).

## Local Interface & Invariants
- **Public Barrel (`index.ts`)**:
  - `index.ts:*` re-exports `./components/SummaryView`, `./utils/excelExport`, and `./types`.
  - **Invariants**: None (pure barrel re-export module).
  - **Side Effects**: None.

## Subdirectories & System Boundaries
- **Components**: [`./components/README.md`](./components/README.md) — `SummaryView` master table, cascading filters, `<HistoricalScopeBar>`, `FullHistoryExportModal`, pagination, and export triggers.
- **Types**: [`./types/README.md`](./types/README.md) — `SummaryRowData` row model and legacy unused `SummaryFilterState` interface (active filter state is typed via `SummaryFilterValues` in `utils/summaryHelpers.ts`).
- **Utils**: [`./utils/README.md`](./utils/README.md) — CSV/Excel formatting and download utilities (`excelExport.ts`) and pure filtering, filter-state types (`SummaryFilterValues` defaulting to `'recent-2-years'`), and label helpers (`summaryHelpers.ts`).
- **Shared Cross-Feature Hooks (`../../hooks/`), Utilities (`../../utils/`) & Domain UI (`../../domain/components/`)**: Two-phase scoped member loader (`useScopedMembersData.ts`), canonical member-first hierarchy resolver (`memberHierarchy.ts`), shared date-period helpers (`datePeriod.ts`), and filter/scope/table domain UI (`FilterCard`, `buildCommonFilterBadges`, `HistoricalScopeBar`, `HierarchyFilterSelects`, `MemberStatusBadge`).

## Global Invariants
- **Calendar 2-Year Scoping & Row Aggregation**: `SummaryView` defaults to `'recent-2-years'` (calendar `now.getFullYear() - 1` through `now.getFullYear()`), loads only in-scope batches via `useScopedMembersData` + `selectBatchIdsForPeriod`, exposes 1-click historical expansion via `<HistoricalScopeBar>` and empty-state `"Buscar en todo el histórico"`, and resolves member hierarchy via `resolveMemberHierarchy` (`isNationalInstitutional` -> `'Nacional'`, `0`/missing/`'no aplica'` -> `'No aplica'`).
- **Disambiguated Full-History Export**: `"Exportar todo"` is gated on `batches.length === 0`; when older batches remain unloaded, it opens `FullHistoryExportModal` offering 0-read loaded-scope export or full-history fetch (`loadAllHistory()`) + CSV build directly from the returned member array.
- **CSV Export Formatting**: `excelExport.ts` prepends a UTF-8 BOM (`\uFEFF`), quotes all cells with `""` escaping, uses CRLF (`\r\n`) row separators, and defaults to `Resumen_Reconocimientos_${YYYY-MM-DD}.csv`.

## Global Side Effects
- **Firestore / Cross-Feature Reads**: `SummaryView` delegates Phase 1 catalog reads (`getAllBatches`, `getHierarchyData`, `getAllRecognitionTypes`) and Phase 2 scoped delta reads (`getMembersByBatchIds`) to `src/hooks/useScopedMembersData.ts` (never calling `getAllMembers`).
- **Browser Downloads & Timers**: `exportToExcel` creates a `Blob`, temporary `<a>` element, and `URL.createObjectURL`/`revokeObjectURL` download; `SummaryView` schedules and cleans up `4000ms` `setTimeout` timers (`toastTimeoutRef`) for toast notifications.

## System Verification
- Run: `npm test -- --run`
