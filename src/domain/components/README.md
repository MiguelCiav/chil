# Shared Domain Components (`src/domain/components/`)

## Overview

Cross-feature Scout-domain UI widgets and app-shell navigation components shared across Chil's authenticated views, kept strictly outside `src/components/` so UI primitives remain domain-agnostic.

## Interface

- `index.ts: *` (re-exports `./MemberStatusBadge`, `./HierarchyFilterSelects`, `./MemberHierarchySelects`, `./FilterCard`, `./filterBadges`, `./HistoricalScopeBar`, and `./navigation`)
- `MemberStatusBadge.tsx:MemberStatusBadge`, `MemberStatusBadge.tsx:MemberStatusBadgeProps`
- `HierarchyFilterSelects.tsx:HierarchyFilterSelects`, `HierarchyFilterSelects.tsx:HierarchyFilterSelectsProps`
- `MemberHierarchySelects.tsx:MemberHierarchySelects`, `MemberHierarchySelects.tsx:MemberHierarchySelectsProps`
- `FilterCard.tsx:FilterCard`, `FilterCard.tsx:FilterCardProps`
- `filterBadges.ts:ActiveFilterBadge`, `filterBadges.ts:BuildCommonFilterBadgesParams`, `filterBadges.ts:buildCommonFilterBadges`
- `HistoricalScopeBar.tsx:HistoricalScopeBar`, `HistoricalScopeBar.tsx:HistoricalScopeBarProps`
- `navigation/index.ts: *` (re-exports `./Sidebar`, `./ScraperSettingsModal`, and `./dataSync`)

## Dependency Rules & Invariants

- **Root Domain Widgets (`MemberStatusBadge`, `HierarchyFilterSelects`, `MemberHierarchySelects`, `FilterCard`, `filterBadges`, `HistoricalScopeBar`)**: May import strictly from `../../components`, `../../types/*`, and `../../utils/*` (`memberHierarchy.ts`, `datePeriod.ts`). Must never import from `src/features/*` or `src/context/*`.
- **App-Shell Navigation ([`./navigation/README.md`](./navigation/README.md))**: `Sidebar`, `ScraperSettingsModal`, and `dataSync.ts` form the single documented app-shell navigation boundary consuming `src/features/auth`, `src/features/batches/api`, `src/features/recognitions/api`, and `src/context/ScraperSettingsContext`.
- **Filter, Scope & Hierarchy Contracts**: `FilterCard` accepts optional `periodOptions` (defaulting to `DATE_PERIOD_OPTIONS` for `/lotes`) and `buildCommonFilterBadges` accepts optional `period.defaultValue` (defaulting to `'all'`) resolving labels via `buildDatePeriodOptions()`; `HistoricalScopeBar` renders loaded vs. total batch counts, unloaded batch count (plus member estimate only when non-null), and a 1-click `"Cargar todo el histórico"` CTA with inline spinner during `loadingHistory`. `HierarchyFilterSelects` supports optional Group cascade (`showGroup`), permanent `"No aplica"` (`includeNoAplicaAlways`), optional `"No scout"` (`includeNoScoutInGroup`), and downward child resets; `MemberHierarchySelects` supports numeric `0` clearing, `hideWhenEmpty`, `layout`, and upward parent hydration via `resolveParentHierarchyForSelection`.
- **Status Semantics**: `MemberStatusBadge` implements the canonical `docs/DESIGN.md` Member Validation Status palette (`emerald`/`purple`/`rose` + Lucide icons) and preserves `"Solvente hasta <fecha>"` when `solventUntil` is passed on active records.

## Verification

- Run: `npm test -- --run`
