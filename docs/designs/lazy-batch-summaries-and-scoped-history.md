# Lazy-Loaded Batch Summaries, Scoped Historical Loading & Sync Hygiene

*   **Author:** Miguel Ciavato
*   **Status:** Proposed
*   **Date:** 2026-12-02

--------------------------------------------------------------------------------

## Overview

Chil is a React 19 single-page application used by up to 8 Scout coordinators to manage recognition batches, verify member solvency (active Scout registration status) against Impeesa (the national Scout registry portal), inspect historical summaries, generate statistics, and export printable PDF certificates. Its data layer runs on Cloud Firestore under the **Firebase Spark free tier** (50,000 document reads/day and 20,000 document writes/day across the entire project) with no Firebase Cloud Functions; Vercel hosts only the Impeesa scraper API.

Previous optimizations eliminated territorial hierarchy reads (`src/data/hierarchy.json`), decoupled certificate templates (`recognition_templates/{id}`), and added a 24-hour IndexedDB cache (`src/lib/persistentCache.ts`). However, whenever a coordinator opens `/lotes`, `/resumen`, or `/estadisticas` on a cold cache, on a second device, or after clicking `"Sincronizar datos"`, Chil downloads **every historical `scout_members` document** for that account (up to 7,000 records across ~350 batches per user). On a national event day where 8 accounts open `/lotes` cold, those initial loads consume ~58,880 reads before any edits or syncs—exceeding Spark's 50,000 reads/day hard stop (`8 RESOURCE_EXHAUSTED`).

This design eliminates full-history member downloads from `/lotes`, bounds `/resumen` and `/estadisticas` to the two calendar years needed for daily work and year-over-year comparisons by default, unifies member and template caching with version-validated (ETag) IndexedDB entries, and turns `"Sincronizar datos"` into a low-cost, cooldown-gated refresh inside `UserProfileMenu`.

--------------------------------------------------------------------------------

## The Problem

Four structural patterns cause excessive cold-start and sync read spikes under Firebase Spark:

1.  **`/lotes` Loads All Historical Members to Render Summary Columns**:
    Opening `/lotes` (`BatchList.tsx`) executes `getAllBatches(uid)` (~200–350 docs) and `getAllMembers(uid)` (up to 7,000 docs) solely to compute per-batch member counts, completeness badges (`Todos registrados`, `Registros pendientes`, `Sin miembros`), multi-territory badges for mixed or merged batches (`regionTokens`, `districtTokens`, `groupTokens`), and preview data for `MergeBatchesModal`. Merging batches (`handleMergeSuccess`) calls `getAllMembers(uid)` a second time. A single cold visit to `/lotes` reads ~7,360 documents (350 batches + 7,000 members + ~10 recognition types) instead of ~360.
2.  **`/resumen` and `/estadisticas` Download Multi-Year History by Default**:
    In daily operation, coordinators inspect and compare the current calendar year and the previous calendar year (for year-over-year deltas); older multi-year history is consulted at most once a year. Because both views default to `'all'` and call `getAllMembers(uid)`, every cold load after cache expiration reads 5–7 years of unchanged historical member records.
3.  **Monolithic User Member Cache Prevents Safe Scoped Loading**:
    `membersCrud.ts` treats `members:${uid}` in RAM and IndexedDB as an authoritative snapshot of every member for that user. Writing a 2-year subset into that key would make older batches appear empty across `BatchDetail`, `mergeBatches`, and `deleteBatch`.
4.  **Prominent Full-Cache Wipe `"Sincronizar datos"` Button Amplifies Quota Spikes**:
    `"Sincronizar datos"` sits in the main `Sidebar`, where repeated clicks wipe all cached batches, members, and Base64 certificate templates for the user and trigger a full browser reload. A single click on `/lotes`, `/resumen`, or `/estadisticas` costs up to ~7,360 reads (plus template reads), and 3–4 repeated clicks from one coordinator can burn ~22,000–30,000 reads.

### Proposed Solution Summary

1.  **Denormalized `batches/{id}.summary` & Lazy Member Loading on `/lotes`**: Persist a versioned, label-free `summary` and ISO-8601 UTC `updated_at` timestamp on each `batches/{id}` document, maintained atomically inside the same Firestore `WriteBatch` on all client batch and member mutations and backfilled for legacy records via a manual CLI script (`scripts/backfill-batch-summaries.mjs`). Disable automatic single-field indexing on `batches.summary` in `firestore.indexes.json`. Remove `getAllMembers` from `/lotes`; load batch members lazily only when opening `/lotes/:id`, opening `MergeBatchesModal`, or downloading a batch ZIP. Keep `BatchDetail` read-only on mount (no write-on-read self-heal).
2.  **Calendar 2-Year Default Scope & ETag-Validated Per-Batch Cache**: Replace the monolithic `members:${uid}` cache with per-batch IndexedDB entries (`batch_members:${uid}:${batchId}`) validated on read against each batch's `updated_at ?? created_at` (and similarly validate `recognition_template:${uid}:${id}` against `recognition_types/{id}.template_updated_at`), with single-transaction bulk `getMany`/`setMany`/`deleteMany` helpers and a `getMembersByBatchIds` delta loader (`where('batch_id', 'in', chunkOf30)`, 0 new composite indexes). Extend per-batch member and template cache TTL to 14 days while keeping `batches:${uid}` and `recognition_types:${uid}` at 24 hours so daily catalog refreshes incur 0 member reads for unchanged batches. Default `/resumen` and `/estadisticas` to calendar `'recent-2-years'` with an always-visible `HistoricalScopeBar`, on-demand set-difference expansion, `"Exportar PDF"` on `/estadisticas`, and a 2-choice export confirmation modal on `/resumen`.
3.  **Cooldown-Gated Selective Sync in `UserProfileMenu`**: Move `"Sincronizar datos"` out of the main `Sidebar` menu into `UserProfileMenu` via app-shell orchestration (`MainLayout` -> `Sidebar` -> `UserProfileMenu`) with a reload-proof 5-minute UID-scoped cooldown (`src/lib/syncCooldown.ts`). Clicking sync refreshes only `batches` and `recognition_types` metadata (~360 reads), prunes deleted batch caches and cold single-doc lookup keys, lets ETag validation lazily refresh only modified batches/templates on next access, and remounts non-editor views via a `syncEpoch` key without `window.location.reload()`.

--------------------------------------------------------------------------------

## Goals

*   **Stay under Firebase Spark's 50,000 reads/day and 20,000 writes/day hard limits** for up to 8 coordinators (worst-case 7,000 historical members / ~350 batches per user) on peak national event days with **zero Firebase Cloud Functions**.
*   **Cut cold `/lotes` reads by ~95%**: Reduce a worst-case cold `/lotes` load from ~7,360 reads to ~360 reads (`batches` + lightweight `recognition_types` only; **0 `scout_members` reads**) while preserving all combined client-side filters (`region`, `district`, `group`, `recognition`, `completeness`, `date`, and text search).
*   **Preserve accurate merge previews and ZIP downloads without eager member loads**: Load only the selected batches' members lazily inside `MergeBatchesModal` (retaining deduplication counts and manual-code conflict alerts) and when downloading a batch ZIP from `/lotes`.
*   **Safe degradation for un-backfilled legacy batches**: Render un-backfilled rows in `/lotes` with 0 extra Firestore reads (`—` count, `"Sin calcular"` completeness state, base batch territory fallback) while keeping ZIP downloads enabled.
*   **Eliminate redundant member reads across views, daily refreshes, and historical expansion**: Unify `/lotes/:id`, `MergeBatchesModal`, `/resumen`, and `/estadisticas` on one ETag-validated per-batch cache (`batch_members:${uid}:${batchId}`) so unchanged batches are read from Firestore at most once per 14-day TTL and expanding from `'recent-2-years'` to `'all'` fetches only unloaded older batches.
*   **Accurate 2-year analytics and clear export scope**: Keep `/estadisticas` year-over-year calculations accurate across `'recent-2-years'`, `'this-year'`, January boundaries, and custom date ranges; keep `FilterCard` and `FilterBar` mounted while loading older history; label `/estadisticas` PDF export as `"Exportar PDF"`; and present a 2-choice confirmation modal on `/resumen`'s `"Exportar todo"` (`"Exportar <prev>–<curr>"` / `"Exportar cargados"` vs. `"Cargar y exportar todo el histórico"`).
*   **Low-cost, cooldown-gated manual sync**: Relocate `"Sincronizar datos"` into `UserProfileMenu` with a reload-proof 5-minute UID-scoped cooldown (~360 reads to refresh `batches` + `recognition_types` metadata, preserving unchanged member history, Base64 templates, and active editor drafts).
*   **Safe Spark-bounded rollout**: Deploy index overrides first, roll out the `v2` frontend second (using zero-read legacy degradation while stamping all new writes), and run per-UID `--dry-run` / `--apply` CLI backfill waves third.

--------------------------------------------------------------------------------

## Non-Goals

*   **Server-side pagination (`limit(20)` + `startAfter`) on `/lotes`**: Excluded because combined `region + district + group + completeness + date` filtering is a required workflow, Firestore forbids multiple `array-contains` clauses and suffers combinatorial growth in composite indexes, and 8 worst-case users × ~350 batches is only ~2,800 reads.
*   **Pre-aggregated `user_stats/{uid}` summary documents or Firebase Cloud Functions triggers**: Excluded to avoid GCP Blaze billing dependency and client-side aggregate drift across 8 arbitrary cross-filters.
*   **Write-on-read lazy self-heal inside `BatchDetail` (`/lotes/:id`)**: Excluded so `/lotes/:id` remains read-only on mount and avoids unexpected background writes, StrictMode races, or multi-tab overwrites.
*   **Denormalizing `created_at` or `issue_year` onto `scout_members` documents**: Excluded because backfilling up to 56,000 member docs exceeds Spark's 20,000 writes/day limit by ~3× and adds unnecessary composite indexes.
*   **Real-time `onSnapshot` listeners or external full-text search services**: Out of scope for single-coordinator-per-account operation.
*   **Hardening `firestore.rules` with `request.auth`**: Tracked separately in [SYNC_HARDENING_RECOMMENDATIONS.md](../SYNC_HARDENING_RECOMMENDATIONS.md).

--------------------------------------------------------------------------------

## Open Questions

*   None. All scope, ETag sync strategy, Spark quota budgeting, backfill tooling, read-only `BatchDetail`, and export UX decisions are finalized.

--------------------------------------------------------------------------------

## Critical User Journeys (CUJs)

### CUJ 1: Cold Load & Combined Filtering on `/lotes` Without Reading `scout_members`

*   **Given**: An authenticated coordinator has 350 historical batches (7,000 total `scout_members`) backfilled with `Batch.summary`, and opens `/lotes` with an empty IndexedDB cache.
*   **When**: `/lotes` mounts and the coordinator applies combined filters (`Region` + `District` + `Group` + `Completitud: Registros pendientes` + `Período`) and types a search query.
*   **Then**:
    1.  `/lotes` reads only `batches` (350 docs) and lightweight `recognition_types` (~10 docs), performing **0 `scout_members` reads** and **0 hierarchy reads**.
    2.  Each row displays member counts, completeness status, and multi-territory badges hydrated from `Batch.summary` and bundled `src/data/hierarchy.json`.
    3.  All combined filters and text search evaluate synchronously in memory with 0 additional Firestore reads, and pressing F5 while the cache is within TTL serves the view from IndexedDB with 0 reads.

### CUJ 2: Lazy Merge Preview, Atomic Mutation, and Un-Backfilled Legacy Fallback on `/lotes`

*   **Given**: A coordinator is on `/lotes` (where `scout_members` have not been loaded), selects 2 batches to merge, and also has 1 older un-backfilled batch lacking `summary`.
*   **When**:
    1.  The coordinator inspects the un-backfilled row and clicks `"Descargar reconocimientos (ZIP)"` on it.
    2.  The coordinator opens `MergeBatchesModal` for the 2 selected batches and confirms `"Fusionar lotes"`.
    3.  Later, the coordinator opens `/lotes/:id`, edits or re-verifies a member, and navigates back to `/lotes`.
*   **Then**:
    1.  The un-backfilled row renders `—` in count and a neutral `"Sin calcular"` badge (never `"Sin miembros"`), keeps ZIP download enabled, and fetches only that batch's members via `getMembersByBatchId` when clicked (displaying a warning toast if 0 eligible members exist).
    2.  `MergeBatchesModal` disables `"Fusionar lotes"` while lazily fetching only the 2 selected batches' members, renders unique counts, duplicate counts, and any manual-code conflict alerts (`codeConflicts` — duplicate recognition codes across merged members with manual codes), and commits the merged batch (with fresh `summary` and `updated_at`) without calling `getAllMembers` on success.
    3.  Opening `/lotes/:id` performs 0 Firestore writes; saving member edits, additions, deletions, or re-verifications atomically updates `batches/{id}.summary` and `updated_at` in the same `WriteBatch` and updates local caches so returning to `/lotes` shows updated counts and territories.

### CUJ 3: 2-Year Scoped `/resumen` and `/estadisticas` With On-Demand Historical Expansion

*   **Given**: A coordinator with 5 years of batches (350 batches total: 120 in `2025–2026` and 230 in `2021–2024`) opens `/resumen` or `/estadisticas` on a cold member cache.
*   **When**:
    1.  The view loads under the default `'recent-2-years'` (`2025–2026`) scope.
    2.  On `/estadisticas`, the coordinator checks year-over-year metrics, clicks `"Exportar PDF"`, then switches to a custom date range starting in `2023`.
    3.  On `/resumen`, the coordinator clicks `"Exportar todo"` while older batches remain unloaded, and selects `"Cargar y exportar todo el histórico"`.
*   **Then**:
    1.  Initial mount fetches only the 120 recent batch IDs via `batch_id in chunkOf30` (4 chunk queries), displays an always-visible `HistoricalScopeBar` showing unloaded older batch counts (and estimated record counts when all older batches are backfilled) from the cached `batches` metadata catalog, and treats `'recent-2-years'` as the neutral baseline (`"Limpiar filtros"` resets to `'recent-2-years'`, never `'all'`).
    2.  On `/estadisticas`, `"Exportar PDF"` prints the active `2025–2026` scope in the PDF header; entering a `2023` custom `startDate` keeps `FilterBar` mounted (via a non-destructive `loadingHistory` indicator) and loads only the uncached `2023` + `2022` (year-over-year companion) batch chunks.
    3.  On `/resumen`, `"Exportar todo"` opens `FullHistoryExportModal` offering `"Exportar 2025–2026 (<N> registros)"` (0 extra reads) or `"Cargar y exportar todo el histórico (+<M> lotes)"`; confirming full history fetches only the remaining unloaded batch IDs by set difference, writes them into the per-batch IndexedDB cache, switches scope to `'all'`, and exports the full CSV without re-reading already-cached `2025–2026` batches.

### CUJ 4: Cooldown-Gated Selective Manual Sync in `UserProfileMenu`

*   **Given**: A coordinator created a new batch and updated a certificate template on Laptop A and wants to refresh Laptop B before the 24-hour catalog TTL expires.
*   **When**: The coordinator opens `UserProfileMenu`, clicks `"Sincronizar datos"`, and later opens `UserProfileMenu` again 2 minutes afterward.
*   **Then**:
    1.  `"Sincronizar datos"` is absent from the main `Sidebar` menu and accessible inside `UserProfileMenu`.
    2.  Clicking it refreshes only `batches` (~350 docs) and `recognition_types` (~10 docs) from Firestore (~360 reads), prunes deleted batch caches and cold single-doc lookup keys (`batch:${uid}:${id}`, `recognition_type:${uid}:${id}`), clears cached scraper session status (`chil_scraper_status_${uid}`), persists the cooldown timestamp in `localStorage`, increments `syncEpoch` in `MainLayout` to remount read-only views (leaving editor routes `/lotes/nuevo` and `/reconocimientos/:id/plantilla` untouched), and displays a confirmation toast `"Datos sincronizados con el servidor"`. On subsequent reads, ETag version checks lazily re-fetch only batches whose `updated_at` changed and templates whose `template_updated_at` changed, preserving all unchanged historical members and Base64 templates.
    3.  Opening `UserProfileMenu` 2 minutes later shows `"Sincronizar datos"` disabled with the remaining countdown (`"Disponible en 03:00"`), surviving browser reloads and syncing across tabs.

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

The architecture spans three layers inside Chil's existing feature boundaries, enforcing one-way module dependencies (eliminating both `batchesCrud` <-> `membersCrud` and `features/auth` <-> `ScraperSettingsContext` cycles) with zero Firebase Cloud Functions dependencies.

```text
+-----------------------------------------------------------------------------------------+
|                        App Shell & Navigation (MainLayout / Sidebar)                    |
|  MainLayout.tsx (syncEpoch key on <main> for read-only routes + outer <Toast>)          |
|    -> Sidebar.tsx -> navigation/dataSync.ts (runSelectiveDataSync)                      |
|    -> UserProfileMenu.tsx (pure auth UI receiving onSyncData + cooldown props)          |
+-----------------------------------------------------------------------------------------+
                                            |
                                            v
+-----------------------------------------------------------------------------------------+
|                                 Feature Views (React 19)                                |
|  /lotes (BatchList)     /lotes/:id (BatchDetail)     /resumen & /estadisticas           |
|  - getAllBatches()      - getBatchById() [read-only] - useScopedMembersData()           |
|  - 0 member reads       - getMembersByBatchId()      - HistoricalScopeBar               |
|  - MergeBatchesModal -> lazy getMembersByBatchIds()  - FullHistoryExportModal (/resumen)|
|  - ZIP download      -> lazy getMembersByBatchId()   - 'recent-2-years' default         |
+-----------------------------------------------------------------------------------------+
                |                                                        |
                v                                                        v
+--------------------------------------------------------+  +-----------------------------+
|  Batches/Members One-Way DAG (src/features/batches/api)|  | Recognitions API            |
|  batchesCrud.ts                                        |  | recognitions/api/index.ts   |
|    | (imports sanitizeMemberForSave,                   |  | - getAllRecognitionTypes    |
|    |  getMembersByBatchId/Ids)                         |  |   ({ forceRefresh })        |
|    v                                                   |  | - saveCertificateTemplate   |
|  membersCrud.ts (private per-batch cache + ETag check) |  |   stamps template_updated_at|
|    |                                                   |  | - template ETag check (14d) |
|    v                                                   |  +-----------------------------+
|  batchesStore.ts (leaf: batches cache,                 |                 |
|   resolveOrFetchBatchById, patchBatchSummaryInCache,   |                 |
|   commitChunkedBatches)                                |                 |
+--------------------------------------------------------+                 |
                |                                                          |
                +----------------------------+-----------------------------+
                                             |
                       +---------------------+---------------------+
                       v                                           v
+-----------------------------------------------+   +-------------------------------------+
| Shared Domain-Agnostic Layer (src/lib/)       |   | Cloud Firestore (Spark Tier)        |
| - persistentCache.ts (record v2, 1-tx getMany/|   | - batches/{id} { summary,           |
|   setMany/deleteMany, cross-tab sync ping)    |   |   updated_at } [summary unindexed]  |
| - syncCooldown.ts (5-min UID cooldown,        |   | - scout_members/{docId}             |
|   SCRAPER_STATUS_STORAGE_PREFIX)              |   |   [batch_id in chunkOf30; 0 indexes]|
+-----------------------------------------------+   | - recognition_types/{id}            |
                                                    |   { ..., template_updated_at }      |
+-----------------------------------------------+   | - recognition_templates/{id}        |
| Operational CLI (scripts/)                    |-->+-------------------------------------+
| - backfill-batch-summaries.mjs (Web SDK,      |
|   --dry-run/--apply/--uid/--force)            |
+-----------------------------------------------+
```

### 1. Acyclic Module Boundaries

Two circular import hazards are eliminated cleanly with minimal file count:

1.  **One-way 3-file Batches/Members API DAG (`batchesCrud.ts` -> `membersCrud.ts` -> `batchesStore.ts`)**:
    *   `batchesStore.ts` (new leaf module) owns batch RAM/IndexedDB caches (`batches:${uid}` and cold single-batch lookup `batch:${uid}:${id}` used when opening `/lotes/:id` directly before visiting `/lotes`), `resolveOrFetchBatchById` (direct Firestore `getDoc` fallback without importing `batchesCrud.ts`), `patchBatchSummaryInCache`, and `commitChunkedBatches`.
    *   `membersCrud.ts` owns private per-batch member caching (`batch_members:${uid}:${batchId}`), legacy document ID mapping, and member CRUD/query helpers; it imports only downward from `batchesStore.ts`, `hierarchyApi.ts`, and `batchTerritorial.ts`—never from `batchesCrud.ts`.
    *   `batchesCrud.ts` imports downward from `membersCrud.ts` and `batchesStore.ts`. Any backward-compatible `getAllMembers` wrapper (if retained for legacy test helpers) lives in `src/features/batches/api/index.ts` above both CRUD modules.
2.  **App-shell sync boundary (`MainLayout` -> `Sidebar` -> `UserProfileMenu`)**:
    *   `src/lib/syncCooldown.ts` stays domain-agnostic, hosting UID cooldown persistence and `SCRAPER_STATUS_STORAGE_PREFIX` (shared by `AuthContext` and `ScraperSettingsContext`—the `localStorage` cache of the user's Impeesa scraper login status, cleared on manual sync so stale session indicators refresh).
    *   `src/domain/components/navigation/dataSync.ts` sits inside Chil's documented app-shell navigation boundary and orchestrates cross-feature refreshes (`batches/api` + `recognitions/api`). `MainLayout.tsx` wires `onSyncData` and cooldown state through `Sidebar` into `UserProfileMenu.tsx`, keeping `src/features/auth` free of `batches`, `recognitions`, and `ScraperSettingsContext` imports.

### 2. Denormalized `Batch.summary` Schema, Hydration & Atomic Write-Through

#### 2.1 Firestore & TypeScript Contract (`src/types/batch.ts`)

Add a versioned, label-free `summary` object and ISO-8601 UTC `updated_at` timestamp to `Batch`:

```ts
export const BATCH_SUMMARY_VERSION = 1;

export interface BatchSummary {
  version: typeof BATCH_SUMMARY_VERSION;
  member_count: number;
  pending_count: number;
  eligible_count: number;
  region_keys: string[];   // sorted desc by count, then canonical key tie-breaker: 'id:<n>' | 'nacional' | '0'
  district_keys: string[]; // sorted desc by count, then canonical key tie-breaker: 'id:<n>' | '0'
  group_keys: string[];    // sorted desc by count, then canonical key tie-breaker: 'id:<n>' | 'no_scout' | '0'
}

export interface Batch {
  // ...existing fields...
  updated_at?: string; // ISO-8601 UTC timestamp
  summary?: BatchSummary;
}
```

*   **Completeness semantics**: A batch member is counted in `pending_count` when `member.status === 'pending'` (awaiting Impeesa solvency verification) and in `eligible_count` when eligible for certificate ZIP generation (every non-pending member, i.e., `registered` or `exceptional`, matching `isMemberEligibleForCertificate` in [multi-territory-batch-attribution.md](./multi-territory-batch-attribution.md)). `member_count === 0` renders `"Sin miembros"`, `pending_count > 0` renders `"Registros pendientes (N)"`, and `member_count > 0 && pending_count === 0` renders `"Todos registrados"`.
*   **Territorial keys & edge cases**: Keys follow [multi-territory-batch-attribution.md](./multi-territory-batch-attribution.md): `'id:<n>'` for positive hierarchy IDs, `'nacional'` for national institutional batches/members (`isNationalInstitutional`), `'no_scout'` for non-Scout recipients (`allNoScout` when every member is non-Scout; suppressed when mixed with Scout groups unless explicitly represented), and `'0'` for `"No aplica"` / unassigned territory (including positive `"NO APLICA"` district records normalized to `'0'` and empty batches storing `['0']`). Arrays are stored sorted descending by member frequency and ascending by canonical ID (`id:<n>` numerically, followed by sentinel keys).
*   **Zero `undefined` properties**: Every field is a required primitive or string array (Firestore's `ignoreUndefinedProperties` defaults to `false` in `getFirestore(app)`).
*   **Label-free hydration**: Territory display names (`Región Capital`, `Nacional`, `No scout`, `No aplica`) and Spanish completeness labels are hydrated at read time from bundled `src/data/hierarchy.json` (0 Firestore reads). Label renames in `hierarchy.json` take effect immediately without backfill; structural parent reassignments (moving a group to another district or region) require re-running `--force` backfill (documented in [HIERARCHY_MAINTENANCE.md](../HIERARCHY_MAINTENANCE.md)). Because `/lotes` renders token labels without per-token breakdown counts, `TerritorialToken.count` becomes optional (`count?: number`) and is omitted during summary hydration.
*   **Disabled Firestore auto-indexing**: Add a `fieldOverrides` entry in `firestore.indexes.json` disabling single-field indexing on `batches.summary`:

```json
{
  "indexes": [],
  "fieldOverrides": [
    {
      "collectionGroup": "batches",
      "fieldPath": "summary",
      "ttl": false,
      "indexes": []
    }
  ]
}
```

#### 2.2 Atomic Write-Through Matrix (All 7 Write Paths)

Every batch or member mutation computes `summary` from the complete deduplicated member list for that batch and commits `{ summary, updated_at }` in the **same Firestore `WriteBatch`** as the member writes:

| Write Path | Member List Source | Firestore Commit Contract | Cache Write-Through |
| :--- | :--- | :--- | :--- |
| `createBatch` | `[]` (empty) | `setDoc(batches/{id})` with empty `summary` (`member_count: 0`, `*_keys: ['0']`) + `updated_at` | Upsert in `batchesStore` + seed empty `[]` in `membersCrud` |
| `createBatchWithMembers` | `sanitizedMembers` | Single `WriteBatch` if `<= 450` ops; if `> 450` ops, commit `batches/{id}` in the **final** chunk after member chunks succeed | Upsert in `batchesStore` + set batch members with `batchVersion` |
| `updateBatch` | Preserve `summary` via `updateDoc`; if `region_id`, `district_id`, or `group_id` changed, fetch `getMembersByBatchId(id)` and recompute `summary` | `updateDoc(batches/{id}, { ...changedFields, updated_at, ...(recomputedSummary ? { summary } : {}) })` | Patch updated batch in `batchesStore` |
| `mergeBatches` | `survivingMembers` | Single `WriteBatch` if `<= 450` ops; if `> 450` ops, write new `batches/{id}` in final create chunk before delete chunks | Evict source batches/members + upsert merged batch & members |
| `createMember` | Existing batch members (`getMembersByBatchId(batchId)`) + new member | 2-op `WriteBatch`: `set(scout_members/{docId})` + unconditional `update(batches/{id}, { summary, updated_at })` | Update batch members (with new `batchVersion`) + `patchBatchSummaryInCache` |
| `updateMember` / `saveBatchMemberUpdates` | `updateMember` delegates to `saveBatchMemberUpdates`; asserts single finite `batch_id`; resolves full batch members, applies removals + upserts (deduplicated) | `WriteBatch`: member `set`/`delete` ops + unconditional `update(batches/{id}, { summary, updated_at })` in final chunk | Post-commit legacy doc ID cleanup + update batch members + `patchBatchSummaryInCache` |
| `deleteBatchMember` | Existing batch members minus deleted canonical doc ID | 2-op `WriteBatch`: `delete(scout_members/{actualDocId})` + unconditional `update(batches/{id}, { summary, updated_at })` | Update batch members + `patchBatchSummaryInCache` |

*   **Canonical vs. legacy `scout_members` document IDs**: New `scout_members` writes use deterministic canonical document IDs (`${batch_id}_${normalizedCedula}`), whereas historical imports used random Firestore IDs ("legacy doc IDs"). Per-batch cache records persist a `legacyDocIds` map (`canonicalKey -> actualDocId`) alongside the deduplicated member array so updates and deletions target the actual Firestore document ID (`actualDocId`) without extra queries.
*   **Deleted-batch resurrection prevention**: Member mutations unconditionally use `batchOp.update(batchRef, { summary, updated_at })` rather than `set(..., { merge: true })`, so editing a member in one tab fails rather than resurrecting a batch concurrently deleted in another tab.
*   **Authoritative `deleteBatch`**: Because deleting a batch is rare and destructive, `deleteBatch` queries `where('batch_id', '==', batchId)` directly from Firestore (~20 reads) rather than trusting a cached member list, preventing orphaned `scout_members` created on another device.
*   **Read-only `BatchDetail`**: Opening `/lotes/:id` executes read queries only (`getBatchById`, `getMembersByBatchId`, `getHierarchyData`, `getRecognitionTypeById`) with **0 Firestore writes** on mount.

#### 2.3 `/lotes` Legacy Degradation & Lazy `MergeBatchesModal`

*   **`BatchList.tsx`**: Remove `members` state, `membersByBatchId`, and every `getAllMembers` call (including `handleMergeSuccess`). Build `BatchRowData` from `batch.summary` when `batch.summary?.version === BATCH_SUMMARY_VERSION`, or from `buildLegacyBatchFallbackProjection(batch, hierarchy)` when absent.
*   **Explicit uncalculated state (`hasSummary: false`)**:
    *   `BatchRowData` carries `hasSummary: boolean`, `memberCount: number | null`, `eligibleCount: number | null`, and `completenessStatus: BatchListCompletenessStatus` (`CompletenessStatus | 'unknown'`).
    *   Uncalculated rows render `—` in `CANTIDAD` and a neutral `"Sin calcular"` pill in `COMPLETITUD` (never `"Sin miembros"`).
    *   `"Descargar reconocimientos (ZIP)"` remains **enabled** when `!hasSummary` (matching its tooltip). Before launching the ZIP progress modal, `handleDownloadPDF` fetches `getMembersByBatchId(batchId)` and checks eligible members; if 0 eligible members exist, it shows a warning toast (`"Este lote no tiene miembros elegibles para descargar certificados."`) without starting a ZIP download.
    *   Expose `"Sin calcular"` in the `Completitud` filter when uncalculated legacy batches exist, and render a non-blocking banner when territorial or completeness filters are active alongside uncalculated batches (`"Hay N lote(s) antiguos sin resumen calculado; sus filtros territoriales y de completitud pueden ser parciales."`).
*   **`MergeBatchesModal.tsx`**: On open, lazily call `getMembersByBatchIds(selectedBatchIds, userId)` with stale-close cancellation. While loading or errored, disable `"Fusionar lotes"` and display inline progress or `ErrorAlert` with retry. Once loaded, refresh per-batch counts and consolidated group labels using `getBundledHierarchyData()`, display exact `totalUniqueMembers`, `duplicateCount`, and `codeConflicts` warnings, and warm the per-batch cache so `mergeBatches()` reads 0 extra docs on submit.

### 3. ETag-Validated Per-Batch Cache & 2-Year Calendar Scoping

#### 3.1 ETag-Validated Per-Batch & Template Cache (`src/lib/persistentCache.ts`, `membersCrud.ts`, `recognitions/api/index.ts`)

Unify member caching at the per-batch level and eliminate stale-cache split-brain across independent TTLs via pull-validation (ETag checks) on read:

1.  **Bulk IndexedDB Transactions & Record Version Bump (`src/lib/persistentCache.ts`)**:
    *   Extend `PersistentCacheAdapter` with single-transaction `getMany(keys)`, `setMany(records)`, and `deleteMany(keys)`.
    *   Introduce `PERSISTENT_RECORD_VERSION = 2` (decoupled from the IndexedDB schema version `1` to avoid `onblocked` multi-tab upgrades), stamped on every `setPersistentEntry` / `setPersistentEntries` write and verified on every read so `v1` records auto-evict without DB version upgrades.
    *   Delete the retired `members:${uid}` key once on `v2` initialization (`getAllBatches` / auth init) so 5–10 MB of stale `v1` payloads are not orphaned in IndexedDB.
    *   **Cross-tab sync notification contract**: `persistentCache.ts` broadcasts lightweight `localStorage` ping events (`notifyTabs = true`) on mutations so peer tabs clear their RAM caches and re-read fresh IndexedDB snapshots on next access. Read-through bulk member hydrations pass `notifyTabs = false` to avoid invalidating peer tabs' RAM on pure reads.
2.  **ETag Pull-Validation & Extended 14-Day TTL**:
    *   Keep `batches:${uid}` and `recognition_types:${uid}` at **24-hour TTL**.
    *   Store `batchVersion: batch.updated_at ?? batch.created_at` inside each `batch_members:${uid}:${batchId}` record (`{ members, legacyDocIds, batchVersion }`) with a **14-day TTL**.
    *   Stamp `template_updated_at` (ISO-8601 UTC) on `recognition_types/{id}` inside `saveCertificateTemplate`'s existing 2-op `WriteBatch` (0 extra writes, preserved on `updateRecognitionType`), and store `templateVersion: recognition.template_updated_at ?? ''` inside `recognition_template:${uid}:${id}` with a **14-day TTL**.
    *   On read, `getMembersByBatchIds` checks RAM and bulk `getMany` against each batch's current `updated_at ?? created_at` from `batchesStore`; `getRecognitionTypeById` checks cached templates against `recognition.template_updated_at`. Any mismatch is treated as a cache miss and re-fetched from Firestore. Result: daily 24h catalog refreshes incur **0 member or template reads** for unchanged records, and split-brain between `batches` and `batch_members` is structurally impossible.
3.  **Delta Loader `getMembersByBatchIds(batchIds, userId?)` (`membersCrud.ts`)**:
    *   Deduplicate `batchIds`; return `[]` if empty.
    *   Resolve hits from RAM and in-flight per-batch promises (`inFlightByBatchId`), then run a single `getMany` transaction for RAM misses, validating `batchVersion` on each hit.
    *   Fetch only `missingBatchIds` in chunks of 30 (`where('batch_id', 'in', chunk)`, concurrency 4, **0 composite indexes**), registering per-`batchId` in-flight promises before awaiting queries so overlapping calls or React 19 StrictMode double-effects do not duplicate reads.
    *   Persist each succeeded chunk (including `[]` for empty batches and `legacyDocIds` + `batchVersion`) via single-transaction `setMany(..., notifyTabs = false)` so retries after a partial failure never re-read succeeded chunks.

#### 3.2 Calendar `'recent-2-years'` Period & Shared Scoped Loader

1.  **Unified Date Period Contract (`src/utils/datePeriod.ts`)**:
    *   Consolidate period unions into `DatePeriodFilter` exported from `src/utils/datePeriod.ts` (preserving `export type DatePeriod = DatePeriodFilter` in `src/types/filters.ts`), adding `'recent-2-years'`.
    *   Evaluate `'recent-2-years'` by calendar years (`itemDate.getFullYear() >= now.getFullYear() - 1`, e.g., `2025–2026`), labeled explicitly via `getRecentTwoYearsLabel(now?)` (`"2025–2026 (Últimos 2 años)"`).
    *   Parameterize `FilterCard` (`periodOptions?`) and `buildCommonFilterBadges` (`defaultValue?: DatePeriodFilter = 'all'`) so `/lotes` keeps `'all'` as its neutral baseline while `/resumen` and `/estadisticas` pass `periodOptions={buildDatePeriodOptions()}` and `defaultValue: 'recent-2-years'` (`"Limpiar filtros"` resets to `'recent-2-years'`, never `'all'`).
2.  **Shared Layer Placement & Two-Phase Scoped Loader**:
    *   **`src/hooks/useScopedMembersData.ts`**: Shared two-phase loader used by both `/resumen` and `/estadisticas` (zero cross-feature coupling). Phase 1 loads `batches`, `hierarchy`, and `recognition_types`. Phase 2 accepts `requiredBatchIds: number[]` computed by the calling view, monotonically accumulates `loadedBatchIds` and `members` via `getMembersByBatchIds`, guards against out-of-order responses with a request sequence counter, and separates initial `loading`/`error` from non-destructive `loadingHistory`/`historyError` + `retryHistoryLoad` so `FilterCard` and `FilterBar` remain mounted during historical expansion.
    *   **`src/domain/components/HistoricalScopeBar.tsx`**: Shared always-visible scope bar rendered above results (outside collapsed `FilterCard`) in both `/resumen` and `/estadisticas`, displaying loaded vs. total batch counts, unloaded older batch count (plus record count only when `unloadedOlderMemberCount !== null`, i.e., every unloaded batch has a `summary`), and a 1-click `"Cargar todo el histórico"` action that loads remaining batches and switches the active period filter to `'all'`.
    *   **Custom date trigger rule**: When `period === 'custom'`, do not fetch older history while `startDate` is empty or malformed; fetch historical batches only once a valid `YYYY-MM-DD` `startDate` precedes `Jan 1 of currentYear - 1` (preventing accidental full-history downloads when a user selects `endDate` first).
    *   **`/estadisticas` Year-over-Year Target Years (`determineTargetYears`)**: `determineTargetYears(batches, filters)` picks the two comparison years `{ currentYear, previousYear }` displayed in YoY KPIs and charts. Pin `'recent-2-years'` (and `'this-month'`, `'last-30'`, `'last-90'`) to `{ now.getFullYear(), now.getFullYear() - 1 }`, pin `'this-year'` to `{ now.getFullYear(), now.getFullYear() - 1 }`, parse custom `startDate` in local midnight (`${startDate}T00:00:00.000` — fixing the UTC shift bug where `new Date('2025-01-01')` evaluated as `2024` in UTC-4 Venezuela), and fall back to `Math.max(...allBatchYears)` only when `period === 'all'`. Accounts with 0 batches in `currentYear`/`previousYear` stay scoped and display `HistoricalScopeBar`'s `"Cargar todo el histórico"` CTA rather than silently loading older years or rendering misleading `0 vs 0` charts for an older year.
3.  **Disambiguated Export Flows**:
    *   **`/estadisticas` (`StatisticsDashboard.tsx`)**: Rename `"Exportar todo"` to **`"Exportar PDF"`**; `getPeriodSummaryLabel` emits the explicit calendar scope (`2025–2026`, `Todo el histórico`, etc.) printed in the PDF header.
    *   **`/resumen` (`SummaryView.tsx` & `src/features/summary/components/FullHistoryExportModal.tsx`)**: Disable `"Exportar todo"` when `batches.length === 0` (instead of `flatData.length === 0`, where `flatData` is the flattened table rows for currently loaded batches). If `unloadedOlderBatchCount === 0`, export immediately. Otherwise open `FullHistoryExportModal` showing unloaded older batch counts (and estimated records if `unloadedOlderMemberCount !== null`) with:
        *   **Button 1**: `"Exportar ${prevYear}–${currYear} (${flatData.length} registros)"` when only recent-2-years batches are loaded, or `"Exportar cargados (${flatData.length} registros)"` if additional custom-range batches are already loaded (0 extra reads),
        *   **Button 2**: `"Cargar y exportar todo el histórico (+${unloadedOlderBatchCount} lotes)"` (calls `loadAllHistory()`, switches period to `'all'`, and builds CSV rows directly from the returned member array to avoid stale React closures), and
        *   **Button 3**: `"Cancelar"`.
    *   When `unloadedOlderBatchCount > 0`, `/resumen`'s `"Exportar filtrados"` toast explicitly states the active loaded scope (e.g., `"Se exportaron N registros (alcance 2025–2026)"`).

### 4. Sync Hygiene — Navigation-Layer Selective Sync & `syncEpoch` Refresh

1.  **Domain-Agnostic Cooldown Utility (`src/lib/syncCooldown.ts`)**:
    *   Exports `SCRAPER_STATUS_STORAGE_PREFIX`, `SYNC_COOLDOWN_STORAGE_PREFIX`, `SYNC_COOLDOWN_MS` (5 minutes), `getRemainingSyncCooldownMs(uid)` (clamped `[0, SYNC_COOLDOWN_MS]`, resilient to corrupt/future timestamps), `recordManualSyncTimestamp(uid)`, `formatCooldownCountdown(ms)` (`mm:ss`), and `subscribeSyncCooldown(uid, onChange)` via `window` `storage` events.
2.  **Cross-Feature Selective Sync (`src/domain/components/navigation/dataSync.ts`)**:
    *   `runSelectiveDataSync(uid)`:
        1.  Calls `getAllBatches(uid, { forceRefresh: true })` (~350 reads) and `getAllRecognitionTypes(uid, { forceRefresh: true })` (~10 reads) — bypassing RAM/IDB and updating `batches:${uid}` and `recognition_types:${uid}`.
        2.  Prunes IndexedDB/RAM `batch_members:${uid}:${id}` and cold `batch:${uid}:${id}` keys for any batch IDs that disappeared from the fresh catalog, and clears cold `recognition_type:${uid}:${id}` lookup keys. Unchanged historical `batch_members` and Base64 `recognition_templates` remain intact; any modified batch or template is lazily re-fetched on next read via ETag version mismatch.
        3.  Removes `chil_scraper_status_${uid}` in `localStorage`, broadcasts a cross-tab cache sync ping (`notifyCrossTabCacheUpdate(uid)`), and writes `chil_sync_cooldown_${uid}` strictly after all server fetches succeed.
3.  **Zero-Reload App-Shell Wiring (`MainLayout.tsx` -> `Sidebar.tsx` -> `UserProfileMenu.tsx`)**:
    *   Remove `"Sincronizar datos"` and cache-eviction logic from `Sidebar.tsx`; forward `onSyncData`, `isSyncing`, and `syncCooldownMs` props to `UserProfileMenu.tsx`.
    *   In `MainLayout.tsx`, render `<Toast>` outside `<main>` and maintain `syncEpoch` state applied as `key={syncEpoch}` on `<main>` only for read-only routes (excluding active editor routes `/lotes/nuevo` and `/^\/reconocimientos\/[^/]+\/plantilla$/`). When `runSelectiveDataSync` succeeds, increment `syncEpoch` so mounted read-only views re-hydrate from updated caches while editor drafts stay mounted untouched, and display `"Datos sincronizados con el servidor"`. On failure, display an error toast (`"No se pudieron sincronizar los datos. Intenta de nuevo."`) without starting the cooldown.

### 5. Backfill Tooling (`scripts/backfill-batch-summaries.mjs`)

*   Uses the Firebase Web SDK (`firebase/app` + `firebase/firestore`, matching `scripts/seed-hierarchy.mjs` and `scripts/migrations/*.mjs`, requiring no service-account JSON file under current `firestore.rules`).
*   CLI flags: `--dry-run` (default when `--apply` is omitted), `--apply`, `--uid <uid>` (required unless explicit `--all-users` is passed, preventing accidental >50k-read runs across all accounts), and `--force` (default skips batches where `summary.version === 1`).
*   Queries `batches` first, filters out already-backfilled batches (unless `--force`), queries `scout_members` strictly for un-skipped batch IDs in chunks of 30 (`where('batch_id', 'in', chunk)`), computes `{ summary, updated_at: new Date().toISOString() }`, commits Firestore `update` operations in chunks of `<= 450` ops (never full-doc `set`), and prints `{ scanned, skipped, missing, updated, dedupedDuplicates, estimatedReads, estimatedWrites, failedBatchIds }`.
*   Exports its pure summary/deduplication helper behind a CLI entry guard (`if (process.argv[1] === fileURLToPath(import.meta.url))`) so `src/features/batches/utils/__tests__/batchTerritorial.test.ts` verifies 1:1 count-agnostic parity against `deriveBatchSummary` and `deriveBatchTerritorialProjection`.

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: Server-Side Pagination (`limit(20)` + `startAfter`) on `/lotes`

*   **Pros**: Cuts initial `/lotes` read cost on a cold cache from ~350 batch docs to 20 batch docs per page.
*   **Cons**: Firestore does not support partial substring text search, enforces at most one `array-contains` clause per query (breaking combined `region` + `district` + `group` filtering on mixed/merged batches), causes combinatorial growth in composite indexes across optional filters with `orderBy('created_at', 'desc')`, and breaks cross-page selection for `MergeBatchesModal`.
*   **Reason for Rejection**: Combined `region + district + group + completeness + date` filtering on `/lotes` is a required workflow, and once `Batch.summary` removes `scout_members` reads from `/lotes`, 8 worst-case users × ~350 batches is only ~2,800 reads (< 6% of Spark's 50,000 reads/day limit). Re-evaluate only if active users exceed ~25 or per-user batches exceed ~1,000.

### Alternative B: Pre-Aggregated `user_stats/{uid}` Summary Document for `/estadisticas`

*   **Pros**: Reduces initial `/estadisticas` reads to 1 document read when no filters are active.
*   **Cons**: Cannot answer arbitrary combinations of the 8 interactive cross-filters (`searchTerm`, custom date ranges, `region`, `district`, `recognition`, `memberType`, and year-over-year comparisons), and without Firebase Cloud Functions triggers, client-maintained global aggregates drift on partial network failures, concurrent tabs, or CLI scripts.
*   **Reason for Rejection**: Chil runs without Firebase Cloud Functions (Vercel hosts only the Impeesa scraper API), and 2-year scoped batch-chunk loading provides exact cross-filtered analytics without aggregate drift.

### Alternative C: Denormalizing `created_at` / `issue_year` Onto Every `scout_members` Document

*   **Pros**: Allows querying `scout_members` directly by `where('user_id', '==', uid)` + `where('issue_year', '>=', prevYear)` without chunking `batch_id`s.
*   **Cons**: Requires backfilling up to 56,000 `scout_members` documents (~3× Firebase Spark's 20,000 writes/day limit, compared to ~2,800 updates on `batches`), adds composite indexes in `firestore.indexes.json`, requires keeping member timestamps synchronized during `mergeBatches`, and prevents set-difference cache reuse with per-batch caches in `BatchDetail` and `MergeBatchesModal`.
*   **Reason for Rejection**: `where('batch_id', 'in', chunkOf30)` via the existing `buildMembersQueryForBatchChunk` helper requires 0 member backfill writes, 0 composite indexes, and shares one unified per-batch cache across all views.

### Alternative D: Removing `"Sincronizar datos"` From the UI

*   **Pros**: Eliminates any possibility of manual sync read spikes and removes UI and cooldown state.
*   **Cons**: Under a 24-hour catalog TTL, a coordinator who creates or edits a batch on a second device (or after an operational CLI migration) has no in-app way to pull server updates without logging out and back in or clearing browser storage.
*   **Reason for Rejection**: Keeping `"Sincronizar datos"` inside `UserProfileMenu` preserves multi-device recovery while removing it from prominent sidebar exposure.

### Alternative E: Full-Cache IndexedDB Wipe (`clearPersistentCacheForUid`) With Cooldown for `"Sincronizar datos"`

*   **Pros**: Minimal new code; forces a full local reset even if an operator manually edits `scout_members` directly in the Firebase Console without touching `batches/{id}`.
*   **Cons**: Wipes unchanged historical `batch_members` and Base64 `recognition_templates`, forcing a ~2,400–7,360 read spike if triggered while on `/resumen` or `/estadisticas`.
*   **Reason for Rejection**: Refreshing `batches` + `recognition_types` (~360 reads) and relying on ETag pull-validation (`updated_at` / `template_updated_at`) with a 5-minute persistent cooldown refreshes multi-device changes while keeping unchanged history and templates intact.

### Alternative F: Write-on-Read Lazy Self-Heal Inside `BatchDetail` (`/lotes/:id`)

*   **Pros**: Automatically repairs un-backfilled batches or drifted summaries whenever a coordinator opens `/lotes/:id`.
*   **Cons**: Introduces hidden Firestore writes inside a read route, adds canonical summary comparison logic, requires StrictMode and multi-tab write guards, and complicates `BatchDetail` unit tests.
*   **Reason for Rejection**: Keeping `BatchDetail` read-only on mount avoids hidden write races on read views, relying on the idempotent CLI backfill script (`--uid`/`--force`) and atomic client `WriteBatch` commits for summary consistency.

### Alternative G: Automatic Full-User Self-Migration on `/lotes` Mount

*   **Pros**: Eliminates manual backfill execution by migrating each user's legacy batches automatically on their first `/lotes` visit after deploy.
*   **Cons**: Charges the first browser session per user ~7,360 reads and ~350 writes during an interactive page load; if several users open `/lotes` on rollout day, the unscheduled spike trips Firebase Spark's 50,000 reads/day hard stop.
*   **Reason for Rejection**: Controlled `--uid`-partitioned CLI backfill waves combined with zero-read legacy degradation on `/lotes` (Section 2.3 and Section 5) keep rollout read volume bounded and predictable under Spark.

### Alternative H: Single-Confirmation Modal on `/resumen` or Keeping `"Exportar todo"` Label on `/estadisticas`

*   **Pros**: Fewer buttons in `/resumen`'s modal and zero copy/test updates in `StatisticsDashboard.tsx`.
*   **Cons**: Leaves two identically named `"Exportar todo"` buttons on adjacent views with contradictory semantics (`StatisticsDashboard` exports only the filtered PDF, whereas `SummaryView` exports all CSV rows) and forces `/resumen` users who only want the loaded 2-year CSV into downloading full history.
*   **Reason for Rejection**: Renaming `/estadisticas` to `"Exportar PDF"` and offering a 2-choice modal on `/resumen` makes export scope explicit and avoids unnecessary historical reads.

### Alternative I: Incremental `batches` Delta Sync (`where('updated_at', '>', lastSyncAt)`)

*   **Pros**: Reduces manual sync and 24-hour catalog refresh from ~350 batch reads to ~0–20 reads when few batches changed (as outlined in [SYNC_HARDENING_RECOMMENDATIONS.md](../SYNC_HARDENING_RECOMMENDATIONS.md)).
*   **Cons**: Hard-deleted batches (`deleteBatch`) do not match `updated_at > lastSyncAt`, requiring a soft-delete `deleted_at` schema migration across all read/write/merge/backfill paths plus a new composite index `(user_id ASC, updated_at ASC)`.
*   **Reason for Rejection**: Under Spark, full `batches` refresh across all 8 worst-case users is ~2,800 reads/day (5.6% of the 50,000 limit) and handles additions, edits, and hard deletes with 0 composite indexes and 0 soft-delete schema changes.

--------------------------------------------------------------------------------

## Risks & Mitigations

### Peak-Day Spark Quota Budget (8 Worst-Case Users × 350 Batches / 7,000 Members, Assuming 35% in Recent 2 Years)

| Daily Scenario (All 8 Coordinators Combined) | Current (24h IDB) | Proposed (Summary + ETag 14d Cache) | % of Spark 50k Read Cap |
| :--- | :---: | :---: | :---: |
| Cold `/lotes` + 10 detail views each | `58,880` *(exceeds Spark)* | `4,480` (`2,880` catalog + `1,600` detail) | 9.0% |
| First-ever cold `/lotes` + `/resumen` or `/estadisticas` (2-yr slice) | `58,880` *(exceeds Spark)* | `~22,480` (`2,880` catalog + `19,600` 2-yr members) | 45.0% |
| Subsequent peak day after 24h catalog expiry (warm 14d ETag members, 20 edited batches) | `58,880` *(exceeds Spark)* | `~3,280` (`2,880` catalog + `400` changed members) | 6.6% |
| 2 full-history exports + 8 manual syncs on peak day (incremental overhead) | `+58,880` | `+11,980` (`9,100` older members + `2,880` syncs) | +24.0% |
| **Worst-case first cold peak day (all 8 cold + 2 full exports + 8 syncs)** | **`>117,000`** | **`~34,460`** | **68.9%** |
| **Typical warm-ETag peak day (all 8 refresh + edits + 2 full exports + 8 syncs)** | **`>117,000`** | **`~15,260`** | **30.5%** |

### Failure Modes, Constraints & Mitigations

| Risk / Failure Mode | Impact | Mitigation |
| :--- | :--- | :--- |
| **Multi-chunk `WriteBatch` partial failure (`> 450` ops)** in `createBatchWithMembers`, `mergeBatches`, or `saveBatchMemberUpdates` | Earlier member chunks commit while the final `batches/{id}` summary/timestamp chunk fails (or deletes fail after creates in `mergeBatches`), leaving summary/member drift. | Place `batches/{id}` in the final create chunk; on chunk error, log structured `{ batchId, chunkIndex, totalChunks, operationCount }`, evict local cache for affected `batchId`(s), surface an error alert, and recover via user retry or `--uid <uid> --force` CLI backfill. |
| **Concurrent multi-device edits to the same batch** | Device B editing Member Y while holding stale cached members overwrites `batches/{id}.summary` without Member X added by Device A. | Document single-coordinator-per-account operating model; manual sync (`UserProfileMenu`) + ETag validation pull remote changes before edits; `--force` backfill repairs any drifted summary. |
| **IndexedDB unavailable or evicted** (private browsing / browser quota pressure) | Silent fallback to cold Firestore reads on every load, increasing Spark consumption. | Emit rate-limited `console.warn` (once per session) on IndexedDB open/read/write failure; RAM session caches remain active for the session; `/lotes` still incurs 0 member reads via `Batch.summary`. |
| **Peak-day quota burst** (e.g., all 8 users cold on new devices simultaneously with >50% 2-year member density) | Could approach Spark's 50,000 reads/day hard ceiling on a single exceptional day. | ETag 14-day member cache keeps day-2+ peak days at ~30% of Spark's limit; if usage grows beyond Spark, operational fallback is enabling Firebase Blaze with a $1–$2/month billing budget alert (per [SYNC_HARDENING_RECOMMENDATIONS.md](../SYNC_HARDENING_RECOMMENDATIONS.md)). |
| **Open `firestore.rules` (`allow read, write: if true`)** | Unauthenticated requests could exhaust Spark quota or write malformed `summary` objects. | Tracked separately in [SYNC_HARDENING_RECOMMENDATIONS.md](../SYNC_HARDENING_RECOMMENDATIONS.md); Future Improvements documents the exact `where('user_id', '==', uid)` + composite index `(user_id ASC, batch_id ASC)` needed once `request.auth` scoping is enabled. |
| **Out-of-band Firebase Console edits to `scout_members`** (without bumping `batches/{id}.updated_at`) | ETag validation does not detect direct console edits to member docs until 14-day TTL expires. | Logout/login clears all IndexedDB entries for the UID as an escape hatch; `--force` backfill recomputes `summary` and bumps `updated_at`. |
| **Structural `hierarchy.json` parent reassignments** | Persisted `region_keys`/`district_keys` in `Batch.summary` drift until recomputed. | Document running `npm run backfill-batch-summaries -- --uid <uid> --force --apply` in [HIERARCHY_MAINTENANCE.md](../HIERARCHY_MAINTENANCE.md) after structural parent moves. |

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Spark Quota & Performance**:
    *   Cold `/lotes` read cost bounded to `batches + recognition_types` (~360 reads for 350 batches and ~10 recognition types; 0 `scout_members` reads).
    *   Per-batch IndexedDB bulk hydration (`getMany`) executes in 1 `readonly` transaction (target `< 25 ms` for 200 keys on desktop Chrome) instead of `N` sequential per-key transactions (where `N` is the requested batch count).
    *   `Batch.summary` payload stays `< 1 KB` per batch (~200 B typical), `< 0.1%` of Firestore's 1 MB document limit, with single-field indexing disabled via `firestore.indexes.json` `fieldOverrides`.
*   **Rollout & Rollback Safety**:
    *   **Step 1**: Deploy `firestore.indexes.json` (`npx firebase deploy --only firestore:indexes`) and wait for the `batches.summary` override to become active.
    *   **Step 2**: Deploy the `v2` frontend (`PERSISTENT_RECORD_VERSION = 2`). Un-backfilled batches degrade with 0 member reads (`hasSummary: false`), all new `v2` writes immediately stamp `summary` + `updated_at`, and existing browsers auto-evict `v1` records without triggering `indexedDB.open` `onblocked` upgrades across open tabs (plus a one-time cleanup deleting retired `members:${uid}`).
    *   **Step 3**: Run `scripts/backfill-batch-summaries.mjs` in `--dry-run` mode per UID first, then `--apply` in per-UID waves (`--uid <uid>`) staying well under Spark's 50,000 reads/day ceiling. Re-run a verification pass after 24 hours once any stale `v1` browser tabs have reloaded.
    *   **Rollback**: Reverting to the previous `v1` frontend auto-evicts `v2` records on first read and ignores `Batch.summary`, `updated_at`, and `template_updated_at` with zero schema errors (any batch edited by `v1` during rollback is repaired by re-running `--apply` on re-rollout).
*   **Security & Privacy**:
    *   All persistent keys (`batches:${uid}`, `batch:${uid}:${id}`, `batch_members:${uid}:${batchId}`, `recognition_types:${uid}`, `recognition_template:${uid}:${id}`, `chil_sync_cooldown_${uid}`) remain UID-scoped and are skipped when `uid` is empty.
*   **Observability**:
    *   Rate-limited `console.warn` (once per session) on IndexedDB open/read/write failure.
    *   Structured `console.error` logs in `commitChunkedBatches` (`{ batchId, chunkIndex, totalChunks, operationCount }`) and structured counters in the backfill CLI output.

--------------------------------------------------------------------------------

## Additional Resources

*   [firestore-consumption-optimization.md](./firestore-consumption-optimization.md) — Prior Phase 1–5 optimization design and 24-hour IndexedDB addendum.
*   [SYNC_HARDENING_RECOMMENDATIONS.md](../SYNC_HARDENING_RECOMMENDATIONS.md) — Follow-up quota and security hardening recommendations.
*   [multi-territory-batch-attribution.md](./multi-territory-batch-attribution.md) — Canonical `deriveBatchTerritorialProjection` and `resolveMemberHierarchy` rules.
*   [post-emission-batch-member-lifecycle-and-merge.md](./post-emission-batch-member-lifecycle-and-merge.md) — `saveBatchMemberUpdates`, `deleteBatchMember`, and deterministic `mergeBatches` deduplication rules.
*   [HIERARCHY_MAINTENANCE.md](../HIERARCHY_MAINTENANCE.md) — Territorial hierarchy update workflow for `src/data/hierarchy.json`.

--------------------------------------------------------------------------------

## Future Improvements

*   **`firestore.rules` Auth Scoping**: Enforce `request.auth != null && resource.data.user_id == request.auth.uid`, add `where('user_id', '==', uid)` to `buildMembersQueryForBatchChunk` with a composite index `(user_id ASC, batch_id ASC)`, and migrate CLI scripts in `scripts/` to `firebase-admin`.
*   **Scale Re-Evaluation Trigger**: Revisit server-side pagination or search indexing only if active coordinators exceed ~25 or per-user batch counts exceed ~1,000.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Work is partitioned into **6 incremental phases**. Every phase leaves the repository compiling, linted, and passing all Vitest suites before advancing.

---

### Phase 1: Core Types, Date Period Helpers, Persistent Cache v2 & Territorial Summary

#### 1.1 `firestore.indexes.json` (Modify)
*   **Rationale**: Disable automatic single-field indexing on `batches.summary` before backfill so summary key arrays do not consume Firestore index storage/write amplification.
*   **Changes**: Add `{ "collectionGroup": "batches", "fieldPath": "summary", "ttl": false, "indexes": [] }` under `fieldOverrides`; keep `indexes` empty (`[]`).

#### 1.2 `src/types/batch.ts`, `src/types/hierarchy.ts`, `src/types/recognition.ts`, `src/types/filters.ts`, `src/types/index.ts`, `src/features/summary/types/index.ts` (Modify)
*   **Rationale**: Establish shared domain contracts without breaking existing barrel exports or causing circular imports.
*   **Changes**:
    *   `src/types/batch.ts`: Export `BATCH_SUMMARY_VERSION = 1`, `BatchSummary`, and add optional `updated_at?: string` and `summary?: BatchSummary` to `Batch`.
    *   `src/types/hierarchy.ts` & `src/types/index.ts`: Define and export `HierarchyData` (`{ regions: ScoutRegion[]; districts: ScoutDistrict[]; groups: ScoutGroup[] }`) so `hierarchyApi.ts` and `certificatePdfGenerator.ts` share one canonical type without cycles.
    *   `src/types/recognition.ts`: Add optional `template_updated_at?: string` to `RecognitionType`.
    *   `src/types/filters.ts`: Import `DatePeriodFilter` from `../utils/datePeriod` and re-export `export type DatePeriod = DatePeriodFilter` (preserving `src/types/index.ts` compatibility).
    *   `src/features/summary/types/index.ts`: Import `DatePeriodFilter` from `../../../utils/datePeriod` for `SummaryFilterState.datePeriod` instead of the inline literal union.

#### 1.3 `src/utils/datePeriod.ts` & `src/utils/__tests__/datePeriod.test.ts` (Modify)
*   **Rationale**: Consolidate calendar-aligned `'recent-2-years'` filtering and batch-ID selection for scoped views while leaving `/lotes` `DATE_PERIOD_OPTIONS` unchanged.
*   **Changes**:
    *   Add `'recent-2-years'` to `DatePeriodFilter`.
    *   Keep `DATE_PERIOD_OPTIONS` unchanged (without `'recent-2-years'`) for `/lotes`.
    *   Export `getRecentTwoYearsLabel(now?: Date): string` returning `"${prevYear}–${currYear} (Últimos 2 años)"`.
    *   Export `buildDatePeriodOptions(now?: Date)` with exact ordering: `recent-2-years` (`getRecentTwoYearsLabel(now)`), `all` (`"Todo el histórico"`), `this-year`, `this-month`, `last-30`, `last-90`, `custom`.
    *   Add optional `now?: Date` to `matchesRelativePeriod` and `matchesDateRange`; evaluate `'recent-2-years'` by calendar year (`itemDate.getFullYear() >= now.getFullYear() - 1`).
    *   Export `selectBatchIdsForPeriod(batches: Batch[], period: DatePeriodFilter, startDate?: string, endDate?: string, now?: Date): number[]`: when `period === 'custom'` has empty or malformed `startDate` (not matching `/^\d{4}-\d{2}-\d{2}$/`), return the `'recent-2-years'` batch IDs (never triggering an accidental full-history download while typing `endDate` first).
    *   Add unit tests covering `Dec 31 (year-2)` exclusion, `Jan 1 (year-1)` inclusion, explicit calendar-year label, option ordering, and `selectBatchIdsForPeriod` empty/malformed custom bounds.

#### 1.4 `src/lib/persistentCache.ts` & `src/lib/__tests__/persistentCache.test.ts` (Modify)
*   **Rationale**: Support single-transaction bulk reads/writes/deletes, `v1 -> v2` record eviction without `onblocked` IndexedDB upgrades, and observable fallback logging.
*   **Changes**:
    *   Add `PERSISTENT_RECORD_VERSION = 2` (keeping `PERSISTENT_CACHE_SCHEMA_VERSION = 1` for `indexedDB.open`) and `LONG_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000`.
    *   Update `setPersistentEntry` (currently stamping `PERSISTENT_CACHE_SCHEMA_VERSION`) and new `setPersistentEntries` to stamp `version: PERSISTENT_RECORD_VERSION`, and check `record.version !== PERSISTENT_RECORD_VERSION` on every read.
    *   Extend `PersistentCacheAdapter` (`indexedDbAdapter`, `createInMemoryPersistentAdapter`, and `failingAdapter` in `persistentCache.test.ts`) with `getMany(keys: string[]): Promise<Map<string, PersistentRecord>>` (single `readonly` tx), `setMany(records: PersistentRecord[]): Promise<void>` (single `readwrite` tx), and `deleteMany(keys: string[]): Promise<void>` (single `readwrite` tx), with `tx.onerror`/`tx.onabort` guards via `withDb`.
    *   Export `getPersistentEntries<T>(keys: string[]): Promise<Map<string, T>>` (evicting expired/version-mismatched keys in one `deleteMany` call), `setPersistentEntries<T>(entries, ttlMs?, notifyTabs = false)`, and `deletePersistentEntries(keys: string[], uid: string, notifyTabs = false)`.
    *   Add once-per-session rate-limited `console.warn` when IndexedDB open/read/write fails.
    *   Add unit tests for `getMany`/`setMany`/`deleteMany`, `PERSISTENT_RECORD_VERSION` auto-eviction, empty-UID guard, and warning rate limiting.

#### 1.5 `src/features/batches/api/hierarchyApi.ts` (Modify)
*   **Rationale**: Allow synchronous `Batch.summary` derivation during batch/member writes and merge previews with 0 Firestore reads.
*   **Changes**: Export `getBundledHierarchyData(): HierarchyData` returning shallow copies of the normalized bundled `regions`, `districts`, and `groups` arrays from `src/data/hierarchy.json`.

#### 1.6 `src/features/batches/utils/batchTerritorial.ts` & `src/features/batches/utils/__tests__/batchTerritorial.test.ts` (Modify)
*   **Rationale**: Provide one canonical pure implementation for deriving, hydrating, and degrading `Batch.summary`.
*   **Changes**:
    *   Make `TerritorialToken.count?: number` optional; export `BatchListCompletenessStatus = CompletenessStatus | 'unknown'`.
    *   Export `deriveBatchSummary(batchMembers: ScoutMember[], batch: Batch | null | undefined, hierarchy?: HierarchyLookup): BatchSummary` reusing `resolveMemberHierarchy` and `allNoScout` rules to emit label-free `version: 1` counts and sorted canonical key arrays with zero `undefined` properties.
    *   Export `hydrateBatchProjectionFromSummary(summary: BatchSummary, hierarchy?: HierarchyLookup): BatchTerritorialProjection` resolving live labels from `hierarchy.json` and Spanish completeness labels (omitting `count` on tokens).
    *   Export `buildLegacyBatchFallbackProjection(batch: Batch, hierarchy?: HierarchyLookup)`: derives fallback territory tokens from `batch.region_id`/`district_id`/`group_id` with 0 member reads (resolving positive `batch.group_id` upward to its parent `district_id`/`region_id`, normalizing positive `"NO APLICA"` `batch.district_id` to `'0'`, mapping `batch.unit_scope === 'no_scout'` with `group_id === 0` to `'no_scout'` and `'institucional'` with `0,0,0` to `'nacional'`), returning `{ hasSummary: false, memberCount: null, eligibleCount: null, pendingCount: 0, completenessStatus: 'unknown', completenessLabel: 'Sin calcular', regionTokens, districtTokens, groupTokens }`.
    *   Add count-agnostic parity unit tests verifying `{ completenessStatus, completenessLabel, pendingCount, eligibleCount, memberCount }` and ordered `{ kind, key, id, label }` tuples match `deriveBatchTerritorialProjection` across empty batches, `allNoScout`, mixed `no_scout`, `"NO APLICA"` districts, `isNationalInstitutional`, and multi-group merged batches.

*   **Phase 1 Checkpoint**: `npm run lint && npm run build && npm test -- --run`

---

### Phase 2: One-Way Batches/Members API DAG, ETag Pull-Validation & Atomic Write-Through

#### 2.1 `src/features/batches/api/batchesStore.ts` (Create)
*   **Rationale**: Single leaf module breaking the `batchesCrud.ts` <-> `membersCrud.ts` import cycle.
*   **Changes**:
    *   Host `batchesByUserCache`, `coldBatchesByIdCache`, `getBatchesPersistentKey`, `getColdBatchPersistentKey`, `sortBatchesDescending`, `upsertBatchInCache`, `removeBatchesFromCache`, and `commitChunkedBatches(operations, chunkSize = 450, logContext?: { batchId?: number })` (iterative chunk loop preserving backward-compatible signature; logs `{ batchId, chunkIndex, totalChunks, operationCount }` on failure).
    *   Implement `resolveCachedBatchById(batchId, userId?)`: when `batchesByUserCache` (`batches:${uid}`) is warm for the active user, return `null` on miss immediately (treating it as authoritative rather than falling through to `batch:${uid}:${id}`); consult `coldBatchesByIdCache` / `batch:${uid}:${id}` only when `batches:${uid}` is cold.
    *   Export `resolveOrFetchBatchById(batchId, userId?)` (checks cache, falls back to direct `getDoc(doc(db, 'batches', String(batchId)))` without importing `batchesCrud.ts`) and `patchBatchSummaryInCache(batchId, summary, updatedAt, userId?)` (updates both `batches:${uid}` and `batch:${uid}:${id}` in RAM + IndexedDB with `notifyTabs = true`).

#### 2.2 `src/features/batches/api/membersCrud.ts` (Modify)
*   **Rationale**: Retire monolithic `members:${uid}`, unify on ETag-validated `batch_members:${uid}:${batchId}`, enforce atomic `WriteBatch` summary updates, and eliminate imports from `batchesCrud.ts`.
*   **Changes**:
    *   Standardize UID resolution on `userId ?? auth.currentUser?.uid ?? ''`.
    *   Retire `membersByUserCache` and `members:${uid}`. Manage private `membersByBatchCache` (`Map` / `KeyedSessionCache`), `inFlightByBatchId: Map<number, Promise<ScoutMember[]>>`, and `legacyDocIdByCanonicalKey`, persisting `{ members, legacyDocIds, batchVersion }` under `batch_members:${uid}:${batchId}` with `LONG_CACHE_TTL_MS` (14 days).
    *   Implement `getMembersByBatchIds(batchIds: number[], userId?: string): Promise<ScoutMember[]>`:
        *   Deduplicate IDs; resolve expected `batchVersion` (`batch.updated_at ?? batch.created_at`) for each ID from `batchesStore`.
        *   Check RAM + `inFlightByBatchId`; for misses, execute one `getPersistentEntries` (`getMany`) transaction and validate `cached.batchVersion === expectedVersion` (restoring `legacyDocIds` on hit).
        *   Register per-batch promises in `inFlightByBatchId` (cleared in `finally`) before chunking `missingBatchIds` in groups of 30 (`where('batch_id', 'in', chunk)`, concurrency 4), deduplicating per batch, and persisting each succeeded chunk via single-transaction `setPersistentEntries(..., LONG_CACHE_TTL_MS, false)` (explicitly caching `[]` for empty batches).
    *   Make `getMembersByBatchId(batchId, userId?)` delegate directly to `getMembersByBatchIds([batchId], userId)`.
    *   Export `seedBatchMembersCache`, `evictBatchMembersFromCache(batchIds, uid)`, and `sanitizeMemberForSave` for `batchesCrud.ts` / `dataSync.ts`; remove retired `membersByUserCache` helpers (`upsertMembersInCache`, `removeMembersByBatchIdFromCache`).
    *   Upgrade `createMember`, `saveBatchMemberUpdates`, and `deleteBatchMember`: resolve complete batch members via `getMembersByBatchId(batchId, userId)` and parent `Batch` via `resolveOrFetchBatchById(batchId, userId)`, compute `nextSummary = deriveBatchSummary(nextMembers, batch, getBundledHierarchyData())`, assert single finite `batch_id` in `saveBatchMemberUpdates`, commit member ops + unconditional `batchOp.update(doc(db, 'batches', String(batchId)), { summary: nextSummary, updated_at })` in the same `WriteBatch` (final chunk if `> 450` ops), move `legacyDocIdByCanonicalKey.delete` post-commit, on chunk error evict local cache for `batchId`, and on success write-through to `membersByBatchCache` (with new `batchVersion = updated_at`) + `patchBatchSummaryInCache`.
    *   Delegate `updateMember` directly to `saveBatchMemberUpdates([{ next: member }], userId)`.

#### 2.3 `src/features/batches/api/batchesCrud.ts` & `src/features/batches/api/index.ts` (Modify)
*   **Rationale**: Maintain `summary` + `updated_at` on batch create/update/merge, support `{ forceRefresh?: boolean }` on `getAllBatches`, clean up retired `members:${uid}`, and make `deleteBatch` authoritative.
*   **Changes**:
    *   Import strictly downward from `batchesStore.ts`, `membersCrud.ts`, `hierarchyApi.ts`, and `batchTerritorial.ts`.
    *   `getAllBatches(userId?, options?: { forceRefresh?: boolean })`: when `forceRefresh` is true, bypass RAM/IDB and overwrite `batches:${uid}`; run one-time-per-session `deletePersistentEntry(\`members:${uid}\`, uid)` cleanup to reclaim retired `v1` storage.
    *   `createBatch`: stamp `updated_at = created_at` and empty `summary`, seed `[]` with `batchVersion = updated_at` in `membersCrud`.
    *   `createBatchWithMembers`: compute `summary` + `updated_at`; when ops `> 450`, commit `batches/{id}` in the final chunk after member chunks succeed; write-through to both caches.
    *   `updateBatch`: switch from `setDoc` to `updateDoc` patching only changed fields + `updated_at`; when `region_id`, `district_id`, or `group_id` changed relative to `existingData`, fetch `getMembersByBatchId(id, userId)` and include recomputed `summary`; write-through to `batchesStore`.
    *   `mergeBatches`: compute `summary` + `updated_at`; when ops `> 450`, place new `batches/{id}` in final create chunk before delete chunks; evict source batches/members and upsert merged batch & members.
    *   `deleteBatch`: query `where('batch_id', '==', batchId)` directly from Firestore (~20 reads) instead of trusting cached members; delete members + batch and evict both caches.
    *   `src/features/batches/api/index.ts`: re-export `commitChunkedBatches`, `getMembersByBatchIds`, `evictBatchMembersFromCache`, and a 3-line backward-compatible `getAllMembers(userId)` delegating to `getAllBatches` -> `getMembersByBatchIds` (above both CRUD modules).

#### 2.4 `src/features/recognitions/api/index.ts` & `src/features/recognitions/api/__tests__/api.test.ts` (Modify)
*   **Rationale**: Add `{ forceRefresh?: boolean }` catalog refresh and 0-extra-write ETag validation for Base64 templates.
*   **Changes**:
    *   In `saveCertificateTemplate` (`migrateLegacyTemplateIfNeeded`): include `template_updated_at: nowIso` in the existing `recognition_types/{id}` `batch.set(..., { merge: true })` (0 extra writes), store `{ template, templateVersion: nowIso }` under `recognition_template:${uid}:${id}` with `LONG_CACHE_TTL_MS` (14 days), and preserve `template_updated_at` in `updateRecognitionType` and cache writes.
    *   In `getRecognitionTypeById`: validate cached `templateVersion === (recognition.template_updated_at ?? '')`; re-fetch `recognition_templates/{id}` only on mismatch.
    *   Add `{ forceRefresh?: boolean }` to `getAllRecognitionTypes(userId?, options?)` and export `clearColdRecognitionTypeCaches(uid)` for `dataSync.ts`.
    *   Add unit tests in `src/features/recognitions/api/__tests__/api.test.ts` covering `{ forceRefresh: true }`, `template_updated_at` write-through, ETag mismatch re-fetch, and 14-day template preservation.

#### 2.5 `src/features/batches/api/__tests__/api.test.ts` (Modify)
*   **Rationale**: Migrate existing `writeBatch` mocks and cover all new Phase 2 contracts.
*   **Changes**:
    *   Add `update: vi.fn()` to all 10 `writeBatch` mock blocks; update `createMember`, `updateMember`, `deleteBatchMember`, and `getAllMembers` test fixtures/assertions for `WriteBatch` + `batches/{id}` update and `getMembersByBatchIds`; update any assertions assuming `batches/{id}` is `batch.set` index `0`.
    *   Add unit tests for `getMembersByBatchIds` (ETag hit vs. mismatch, 30-ID chunking, `inFlightByBatchId` dedup, partial-chunk persistence, empty `[]` caching), atomic `WriteBatch` `{ summary, updated_at }` across all 7 write paths, `updateBatch` `updateDoc` + territorial recomputation, `> 450`-op final-chunk ordering, and direct Firestore `deleteBatch`.

*   **Phase 2 Checkpoint**: `npm run lint && npm run build && npm test -- --run`

---

### Phase 3: `/lotes` Zero-Member-Read List & Lazy `MergeBatchesModal`

#### 3.1 `src/features/batches/components/list/types.ts`, `src/features/batches/components/list/batchListColumns.tsx`, `src/features/batches/components/list/batchListFilters.ts` (Modify)
*   **Rationale**: Represent un-backfilled legacy rows explicitly while keeping ZIP downloads enabled.
*   **Changes**:
    *   `types.ts`: Add `hasSummary: boolean`, change `memberCount: number | null`, `eligibleCount: number | null`, and `completenessStatus: BatchListCompletenessStatus`.
    *   `batchListColumns.tsx`: Render `—` when `memberCount === null`; add neutral `"Sin calcular"` pill styling for `'unknown'`; update both `disabled` and `title` conditions on the ZIP button to `rowData.hasSummary && rowData.eligibleCount === 0`.
    *   `batchListFilters.ts`: Support `selectedCompleteness: '' | BatchListCompletenessStatus`.

#### 3.2 `src/features/batches/components/BatchList.tsx` & `src/features/batches/components/__tests__/BatchList.test.tsx` (Modify)
*   **Rationale**: Eliminate all `getAllMembers` calls from `/lotes` and support zero-read legacy degradation.
*   **Changes**:
    *   Remove `members` state, `membersByBatchId`, and every `getAllMembers` call (both initial load and `handleMergeSuccess`).
    *   Build `tableData` solely from `batches` using `hydrateBatchProjectionFromSummary` when `batch.summary?.version === BATCH_SUMMARY_VERSION`, else `buildLegacyBatchFallbackProjection`.
    *   Add `unknown: 'Sin calcular'` to `completenessLabels` and add `toastVariant` state (`'success' | 'warning'`) to `<Toast>`.
    *   In `handleDownloadPDF(batchId)`: guard against double-clicks, fetch `getMembersByBatchId(batchId)`, verify eligible members **before** calling `zipDownload.startDownload`, and trigger warning toast `"Este lote no tiene miembros elegibles para descargar certificados."` if 0 eligible members exist.
    *   Show `"Sin calcular"` in the `Completitud` filter when uncalculated batches exist, and render a non-blocking banner (`"Hay ${uncalculatedCount} lote(s) antiguos sin resumen calculado; sus filtros territoriales y de completitud pueden ser parciales."`) when territorial or completeness filters are active.
    *   Pass selected batches (without `members`) to `MergeBatchesModal`.
    *   Update `BatchList.test.tsx` to assert 0 `getAllMembers` calls on mount and post-merge, `Batch.summary` hydration, legacy row rendering (`—`, `"Sin calcular"`, enabled ZIP + 0-eligible warning toast), and banner visibility.

#### 3.3 `src/features/batches/components/list/MergeBatchesModal.tsx` & `src/features/batches/components/list/__tests__/MergeBatchesModal.test.tsx` (Modify)
*   **Rationale**: Lazily fetch only the selected batches' members when opening the merge preview.
*   **Changes**:
    *   Update `BatchMergeOption.memberCount` to `number | null` (render `—` while loading) and remove `members?: ScoutMember[]`.
    *   When `isOpen` becomes `true`, call `getMembersByBatchIds(selectedBatches.map(b => b.id), userId)` with cancellation on close or selection change; reset `newComment` and error state on close.
    *   Display inline loading state while fetching and `ErrorAlert` with retry on error; disable `"Fusionar lotes"` until loading succeeds.
    *   Recompute displayed per-batch counts, consolidated group labels (using `getBundledHierarchyData()`), `totalUniqueMembers`, `duplicateCount`, and `codeConflicts` from the fetched members.
    *   Update `MergeBatchesModal.test.tsx` to verify lazy fetch, loading/error/retry states, null-count fallback, and conflict alerts.

#### 3.4 `src/features/batches/components/BatchDetail.tsx` (Verify — no code changes) & `src/features/batches/components/__tests__/BatchDetail.test.tsx` (Modify)
*   **Rationale**: Lock the read-only mount invariant via regression test without altering already read-only `BatchDetail.tsx`.
*   **Changes**: Add a regression test in `BatchDetail.test.tsx` asserting 0 Firestore write calls (`setDoc`, `updateDoc`, `writeBatch`) on mount for both backfilled and un-backfilled batches.

*   **Phase 3 Checkpoint**: `npm run lint && npm run build && npm test -- --run`

---

### Phase 4: Shared Scoped Loader, `HistoricalScopeBar`, `/resumen` & `/estadisticas`

#### 4.1 `src/hooks/useScopedMembersData.ts` & `src/hooks/__tests__/useScopedMembersData.test.ts` (Create)
*   **Rationale**: Provide one feature-agnostic two-phase scoped member loader shared by `/resumen` and `/estadisticas`.
*   **Changes**:
    *   Signature: `useScopedMembersData({ userId, requiredBatchIds }: { userId?: string; requiredBatchIds: number[] })` returning `{ batches, members, hierarchy, recognitionTypes, loadedBatchIds, loading, loadingHistory, error, historyError, retryHistoryLoad, loadAllHistory, unloadedOlderBatchCount, unloadedOlderMemberCount, isFullHistoryLoaded }`.
    *   Phase 1 loads `getAllBatches(userId)`, `getHierarchyData()`, and `getAllRecognitionTypes(userId)`.
    *   Phase 2 monotonically accumulates `loadedBatchIds` and `members` via `getMembersByBatchIds(missingIds, userId)` with a request-sequence guard and separate `loadingHistory` / `historyError` state.
    *   Computes `unloadedOlderBatchCount` and `unloadedOlderMemberCount: number | null` (returning `null` if any unloaded batch lacks `summary?.version === BATCH_SUMMARY_VERSION`).
    *   `loadAllHistory(): Promise<ScoutMember[]>` fetches all remaining unloaded batch IDs and returns the complete deduplicated member array directly to callers.
    *   Add unit tests covering two-phase loading, monotonic accumulation, request-sequence cancellation, `historyError` + retry, and `null` count when any unloaded batch lacks `summary`.

#### 4.2 `src/domain/components/filterBadges.ts`, `src/domain/components/FilterCard.tsx`, `src/domain/components/HistoricalScopeBar.tsx` (Create), `src/domain/components/index.ts`, `src/domain/components/__tests__/FilterCard.test.tsx` & `src/domain/components/__tests__/HistoricalScopeBar.test.tsx` (Create)
*   **Rationale**: Parameterize neutral default periods and share one scope bar across `/resumen` and `/estadisticas`.
*   **Changes**:
    *   `filterBadges.ts`: Add optional `defaultValue?: DatePeriodFilter` (default `'all'`) to `params.period` so badges emit only when `value !== defaultValue`, resolving labels via `buildDatePeriodOptions()`.
    *   `FilterCard.tsx`: Accept optional `periodOptions` (defaulting to `DATE_PERIOD_OPTIONS` for `/lotes`).
    *   `HistoricalScopeBar.tsx` (Create): Always-visible bar using domain-agnostic `Button` from `src/components/`, rendering `"Mostrando ${scopeLabel} (${loadedBatchCount} de ${totalBatchCount} lotes)"`, unloaded older count (`"+${unloadedOlderBatchCount} lotes históricos"` plus `" (~${unloadedOlderMemberCount} registros)"` only when non-null), and a 1-click `"Cargar todo el histórico"` button with inline spinner while `loadingHistory` is true.
    *   Re-export `HistoricalScopeBar` from `src/domain/components/index.ts` and add unit tests.

#### 4.3 `src/features/summary/components/FullHistoryExportModal.tsx` (Create), `src/features/summary/components/__tests__/FullHistoryExportModal.test.tsx` (Create), `src/features/summary/utils/summaryHelpers.ts`, `src/features/summary/components/SummaryView.tsx`, `src/features/summary/utils/__tests__/summaryHelpers.test.ts`, `src/features/summary/components/__tests__/SummaryView.test.tsx` (Modify)
*   **Rationale**: Scope `/resumen` to `'recent-2-years'` by default and make `"Exportar todo"` explicit when older history is unloaded.
*   **Changes**:
    *   `FullHistoryExportModal.tsx` (Create in `src/features/summary/components/`): Uses domain-agnostic `Modal` and `Button`; displays unloaded older batch count (plus record estimate only when `unloadedOlderMemberCount !== null`) and offers Button 1 (`"Exportar ${prevYear}–${currYear} (${loadedCount} registros)"` when only 2-year batches are loaded, or `"Exportar cargados (${loadedCount} registros)"` when extra custom-range batches are already loaded), Button 2 (`"Cargar y exportar todo el histórico (+${unloadedOlderBatchCount} lotes)"`), and `"Cancelar"`, with loading/error handling.
    *   `summaryHelpers.ts`: Set `INITIAL_SUMMARY_FILTER_VALUES.selectedDatePeriod = 'recent-2-years'` and treat `'recent-2-years'` as the default baseline in `hasActiveSummaryFilters`.
    *   `SummaryView.tsx`: Replace `getAllMembers` with `useScopedMembersData` (`requiredBatchIds = selectBatchIdsForPeriod(...)`); pass `periodOptions={buildDatePeriodOptions()}` to `<FilterCard>` and `defaultValue: 'recent-2-years'` to `buildCommonFilterBadges`; reset period to `'recent-2-years'` on `"Limpiar filtros"` and period badge `onRemove`; render `<HistoricalScopeBar>` above the table (clicking `"Cargar todo el histórico"` or empty-table `"Buscar en todo el histórico"` calls `loadAllHistory()` and sets `selectedDatePeriod` to `'all'`); render inline `historyError` alert without unmounting `<FilterCard>`; disable `"Exportar todo"` when `batches.length === 0`; open `FullHistoryExportModal` when `unloadedOlderBatchCount > 0` (Button 2 builds CSV directly from `loadAllHistory()` result and sets period to `'all'`); include active scope in `"Exportar filtrados"` toast when `unloadedOlderBatchCount > 0`.
    *   Update `summaryHelpers.test.ts` and `SummaryView.test.tsx` (adding `getMembersByBatchIds` to `batches/api` mock) + add `FullHistoryExportModal.test.tsx`.

#### 4.4 `src/features/statistics/hooks/useStatisticsData.ts`, `src/features/statistics/components/FilterBar.tsx`, `src/features/statistics/components/StatisticsDashboard.tsx`, `src/features/statistics/hooks/__tests__/useStatisticsData.test.ts`, `src/features/statistics/components/__tests__/StatisticsDashboard.test.tsx`, `src/features/statistics/utils/__tests__/statsPdfExport.test.ts` (Modify)
*   **Rationale**: Scope `/estadisticas` to `'recent-2-years'`, fix YoY target-year anchoring and UTC `startDate` bug, keep `FilterBar` mounted during historical loading, and rename the PDF export button.
*   **Changes**:
    *   `useStatisticsData.ts`: Set `initialFilterState.period = 'recent-2-years'`; update `hasActiveFilters`; fix `determineTargetYears` to pin `'recent-2-years'`, `'this-month'`, `'last-30'`, `'last-90'`, and `'this-year'` to `{ currentYear: now.getFullYear(), previousYear: now.getFullYear() - 1 }`, parse custom `startDate` with `${filters.startDate}T00:00:00.000` (fixing the UTC shift bug at line 208), handle `endDate`-only custom ranges without triggering full-history load, and fall back to `Math.max(...allBatchYears)` only when `period === 'all'`. Compute `requiredBatchIds` as the union of `selectBatchIdsForPeriod(...)` and batches in `{ currentYear, previousYear }` (skipping older-year union when `period === 'recent-2-years'` and account has 0 recent batches). Consume `useScopedMembersData` and expose `loadingHistory`, `historyError`, `retryHistoryLoad`, `unloadedOlderBatchCount`, `unloadedOlderMemberCount`, `isFullHistoryLoaded`, `loadedBatchCount`, `totalBatchCount`, and `loadAllHistory` on the hook return object. Add `'recent-2-years'` (`getRecentTwoYearsLabel()`) and `'all'` (`"Todo el histórico"`) to `getPeriodSummaryLabel`.
    *   `FilterBar.tsx`: Pass `periodOptions={buildDatePeriodOptions()}` to `<FilterCard>` and `defaultValue: 'recent-2-years'` to `buildCommonFilterBadges`; reset period badge `onRemove` to `'recent-2-years'`.
    *   `StatisticsDashboard.tsx`: Keep `FilterBar` mounted during `loadingHistory` and `historyError` (showing inline loading/error banner above charts); render `<HistoricalScopeBar>` (clicking `"Cargar todo el histórico"` switches `filters.period` to `'all'` and loads remaining batches); rename the PDF export button from `"Exportar todo"` to **`"Exportar PDF"`**.
    *   Update `useStatisticsData.test.ts`, `StatisticsDashboard.test.tsx` (adding `getMembersByBatchIds` to `batches/api` mock), and `statsPdfExport.test.ts` (verifying `'recent-2-years'` period header in generated PDF).

*   **Phase 4 Checkpoint**: `npm run lint && npm run build && npm test -- --run`

---

### Phase 5: Navigation-Layer Selective Sync, `syncEpoch` & `UserProfileMenu` Cooldown

#### 5.1 `src/lib/syncCooldown.ts` & `src/lib/__tests__/syncCooldown.test.ts` (Create)
*   **Rationale**: Domain-agnostic cooldown storage and shared scraper storage key prefix with zero feature imports.
*   **Changes**:
    *   Export `SCRAPER_STATUS_STORAGE_PREFIX = 'chil_scraper_status_'`, `SYNC_COOLDOWN_STORAGE_PREFIX = 'chil_sync_cooldown_'`, `SYNC_COOLDOWN_MS = 5 * 60 * 1000`, `getRemainingSyncCooldownMs(uid)` (clamped `[0, SYNC_COOLDOWN_MS]`), `recordManualSyncTimestamp(uid)`, `formatCooldownCountdown(ms)` (`mm:ss`), and `subscribeSyncCooldown(uid, onChange)` listening to `window` `storage` events.
    *   Add unit tests covering clamping, corrupt/future timestamps, countdown formatting, and cross-tab `storage` events.

#### 5.2 `src/domain/components/navigation/dataSync.ts` & `src/domain/components/navigation/__tests__/dataSync.test.ts` (Create)
*   **Rationale**: App-shell cross-feature sync orchestrator using `{ forceRefresh: true }` and ETag pull-validation.
*   **Changes**:
    *   Export `runSelectiveDataSync(uid: string): Promise<{ totalBatches: number; prunedBatchCount: number }>`: reads previously cached batch IDs (if warm), calls `getAllBatches(uid, { forceRefresh: true })` and `getAllRecognitionTypes(uid, { forceRefresh: true })`, prunes `batch_members:${uid}:${id}` and cold `batch:${uid}:${id}` for deleted batch IDs, calls `clearColdRecognitionTypeCaches(uid)`, removes `chil_scraper_status_${uid}` from `localStorage`, emits `notifyCrossTabCacheUpdate(uid)`, and records `recordManualSyncTimestamp(uid)` only on success.
    *   Add unit tests verifying deleted batch pruning, preservation of unchanged historical batches and Base64 templates, scraper status clearing, and no cooldown recorded on failure.

#### 5.3 `src/features/auth/context/AuthContext.tsx`, `src/context/ScraperSettingsContext.tsx`, `src/layouts/MainLayout.tsx`, `src/domain/components/navigation/Sidebar.tsx`, `src/features/auth/components/UserProfileMenu.tsx` (Modify)
*   **Rationale**: Relocate `"Sincronizar datos"` into `UserProfileMenu` without circular feature imports or destructive hard reloads.
*   **Changes**:
    *   `AuthContext.tsx` & `ScraperSettingsContext.tsx`: Import `SCRAPER_STATUS_STORAGE_PREFIX` from `src/lib/syncCooldown.ts` (re-exporting it from `ScraperSettingsContext.tsx` for backward compatibility).
    *   `MainLayout.tsx`: Manage `syncEpoch`, `isSyncing`, `syncCooldownMs` (subscribed via `syncCooldown.ts`), and an outer `<Toast>` (success/error). Pass `onSyncData`, `isSyncing`, and `syncCooldownMs` to `<Sidebar>`. Apply `key={isEditorRoute ? 'editor' : syncEpoch}` on `<main>` where `isEditorRoute` matches `/lotes/nuevo` or `/^\/reconocimientos\/[^/]+\/plantilla$/`, remounting read-only routes from updated caches while leaving active editors mounted untouched.
    *   `Sidebar.tsx`: Remove `"Sincronizar datos"`, `isSyncing`, and cache-eviction imports; forward `onSyncData`, `isSyncing`, and `syncCooldownMs` props to `UserProfileMenu`.
    *   `UserProfileMenu.tsx`: Render `"Sincronizar datos"` menu item calling `onSyncData` when provided, disabled during `isSyncing` or active cooldown, displaying live `"Disponible en mm:ss"` while open.

#### 5.4 `src/domain/components/navigation/__tests__/Sidebar.test.tsx` & `src/features/auth/components/__tests__/UserProfileMenu.test.tsx` (Modify)
*   **Rationale**: Verify relocation, prop forwarding, countdown formatting, and disabled states.
*   **Changes**: Assert `"Sincronizar datos"` is absent from `Sidebar`, present in `UserProfileMenu`, invokes `onSyncData`, and displays `"Disponible en mm:ss"` while cooling down.

*   **Phase 5 Checkpoint**: `npm run lint && npm run build && npm test -- --run`

---

### Phase 6: Backfill CLI Script, Parity Verification & Blueprint Documentation Sync

#### 6.1 `scripts/backfill-batch-summaries.mjs` (Create) & `package.json` (Modify)
*   **Rationale**: Populate `Batch.summary` and `updated_at` on existing Firestore batches in Spark-safe per-UID waves matching Chil's existing CLI script conventions.
*   **Changes**:
    *   Use Firebase Web SDK (`firebase/app` + `firebase/firestore`, matching `scripts/seed-hierarchy.mjs`) reading project config; guard CLI execution behind `if (process.argv[1] === fileURLToPath(import.meta.url))` so Vitest can import pure helper functions cleanly.
    *   Require `--uid <uid>` unless explicit `--all-users` is provided; default to `--dry-run` unless `--apply` is passed; skip `summary.version === 1` unless `--force` is passed.
    *   Query `batches` first, filter un-skipped batch IDs, query `scout_members` only for un-skipped batch IDs via `where('batch_id', 'in', chunkOf30)`, compute `{ summary, updated_at: new Date().toISOString() }`, commit Firestore `update` operations in `<= 450`-op `WriteBatch` chunks, and print `{ scanned, skipped, missing, updated, dedupedDuplicates, estimatedReads, estimatedWrites, failedBatchIds }`.
    *   Add `"backfill-batch-summaries": "node scripts/backfill-batch-summaries.mjs"` to `package.json`.

#### 6.2 `src/features/batches/utils/__tests__/batchTerritorial.test.ts` (Modify)
*   **Rationale**: Enforce 1:1 count-agnostic parity between `scripts/backfill-batch-summaries.mjs` helper output and canonical `deriveBatchSummary` / `deriveBatchTerritorialProjection` inside `tsconfig.json` and `eslint.config.js` boundaries.
*   **Changes**: Import the pure summary helper from `scripts/backfill-batch-summaries.mjs` and assert identical `BatchSummary` output across empty batches, `allNoScout`, mixed `no_scout`, `"NO APLICA"` districts, `isNationalInstitutional`, and legacy duplicate member docs.

#### 6.3 Documentation & Blueprints Sync (Modify)
*   **Rationale**: Keep architecture maps and runbooks synced per `AGENTS.md` Section 6.
*   **Changes**: Update:
    *   [SITEMAP.md](./SITEMAP.md)
    *   [HIERARCHY_MAINTENANCE.md](../HIERARCHY_MAINTENANCE.md) (document `--force` backfill after structural parent reassignments)
    *   `src/features/batches/README.md`, `src/features/batches/api/README.md`, `src/features/batches/components/README.md`, `src/features/batches/components/list/README.md`, `src/features/batches/hooks/README.md`, `src/features/batches/utils/README.md`
    *   `src/features/recognitions/api/README.md`
    *   `src/features/summary/README.md`, `src/features/summary/components/README.md`, `src/features/summary/utils/README.md`, `src/features/summary/types/README.md`
    *   `src/features/statistics/README.md`, `src/features/statistics/hooks/README.md`, `src/features/statistics/components/README.md`
    *   `src/domain/components/README.md`, `src/domain/components/navigation/README.md`
    *   `src/features/auth/components/README.md`, `src/features/auth/context/README.md`
    *   `src/utils/README.md`

*   **Phase 6 Checkpoint**: `npm run lint && npm run build && npm test -- --run`

---

### Verification Plan

Run the full quality pipeline from the repository root after Phase 6:

*   **Static Analysis & Linting**: `npm run lint` — Exits 0 with 0 ESLint errors or warnings across `**/*.{ts,tsx}`. Verify acyclic imports separately by auditing imports across `batchesStore.ts`, `membersCrud.ts`, `batchesCrud.ts`, `src/lib/syncCooldown.ts`, and `UserProfileMenu.tsx` (since `eslint.config.js` does not include `import/no-cycle`).
*   **Compilation / Build**: `npm run build` (`tsc && vite build`) — Exits 0 with 0 TypeScript or Vite bundling errors.
*   **Unit & Integration Tests**: `npm test -- --run` — Exits 0 across all Vitest suites in `src/`, `functions/__tests__/`, and `scraper-api/__tests__/`, verifying:
    *   Cold `/lotes` executes 0 `scout_members` reads; `handleMergeSuccess` executes 0 `getAllMembers` calls.
    *   All 7 write paths atomically persist `{ summary, updated_at }` matching `deriveBatchTerritorialProjection` (count-agnostic parity).
    *   `BatchDetail` executes 0 Firestore writes on mount.
    *   `getMembersByBatchIds` validates `batchVersion` ETags, fetches only `missingBatchIds` in 30-ID chunks, caches `[]` for empty batches, and never causes `deleteBatch` or `mergeBatches` to treat uncached batches as empty or orphan uncached members.
    *   `/resumen` and `/estadisticas` default to calendar `'recent-2-years'`, preserve YoY across January/custom ranges, keep `FilterCard`/`FilterBar` mounted during `loadingHistory`/`historyError`, label `/estadisticas` as `"Exportar PDF"`, and resolve both paths of `/resumen`'s `"Exportar todo"` modal without stale closure state.
    *   `runSelectiveDataSync` refreshes `batches` + `recognition_types` via `{ forceRefresh: true }`, prunes deleted batch caches and cold lookup keys, preserves unchanged history and Base64 templates, remounts non-editor routes via `syncEpoch` while preserving editor drafts, and enforces the 5-minute UID-scoped cooldown.
*   **Coverage Verification**: `npx vitest run --coverage` — Line/branch coverage on modified modules in `src/**/*.{ts,tsx}` meets or exceeds pre-change baseline percentages.
*   **Rollout Verification**:
    1.  Run `npx firebase deploy --only firestore:indexes` and confirm the `batches.summary` override is active.
    2.  Deploy the `v2` frontend (`PERSISTENT_RECORD_VERSION = 2`) and confirm via browser DevTools Network/IndexedDB panel: cold `/lotes` = 0 `scout_members` reads; F5 on warm `/lotes` (within cache TTL) = 0 Firestore reads; `/resumen` and `/estadisticas` load only 2 calendar years by default; `"Sincronizar datos"` in `UserProfileMenu` refreshes catalogs (~360 reads), preserves unchanged history/templates, and starts the 5-minute countdown.
    3.  Run `npm run backfill-batch-summaries -- --uid <uid>` (default `--dry-run`), confirm `estimatedReads` and `estimatedWrites` fit inside Firebase Spark's 50,000 reads / 20,000 writes daily ceiling, then run `--apply` per UID and a 24-hour verification pass.

--------------------------------------------------------------------------------

*Drafted with EGM*
