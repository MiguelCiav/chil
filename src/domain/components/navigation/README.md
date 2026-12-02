# App-Shell Navigation (`src/domain/components/navigation/`)

## Overview

App-shell navigation rail/mobile drawer (`Sidebar`) and Impeesa scraper connection settings dialog (`ScraperSettingsModal`), isolated from `src/components/` so UI primitives remain decoupled from routing, Firebase Auth state, and scraper backend calls.

## Interface

- `index.ts: *` (re-exports `./Sidebar`, `./ScraperSettingsModal`, and `./dataSync`)
- `Sidebar.tsx:Sidebar`, `Sidebar.tsx:SidebarProps` (`isMobileOpen?`, `onMobileClose?`, `isCollapsed?`, `onToggleCollapse?`, `onSyncData?`, `isSyncing?`, `syncCooldownMs?`)
- `ScraperSettingsModal.tsx:ScraperSettingsModal`
- `dataSync.ts:SelectiveDataSyncResult`, `dataSync.ts:runSelectiveDataSync(uid)`

## Invariants

- `Sidebar.tsx:Sidebar`: Renders authenticated links (`/lotes`, `/lotes/nuevo`, `/reconocimientos`, `/resumen`, `/estadisticas`) + `Ajustes Scraper` trigger (with emerald indicator dot when `sessionStatus?.status === 'active'`) + `UserProfileMenu` (forwarding `onSyncData`, `isSyncing`, and `syncCooldownMs` — `"Sincronizar datos"` lives inside `UserProfileMenu` rather than the sidebar rail) when signed in, or `/login` and `/registro` buttons when signed out; persists internal collapse state in `localStorage` under `chil_sidebar_collapsed`; renders mobile navigation inside `<dialog open aria-modal="true">` with `Escape`-key handling, `Tab`/`Shift+Tab` focus trapping, and focus restoration on close.
- `dataSync.ts:runSelectiveDataSync`: Refreshes `batches` (`getAllBatches(uid, { forceRefresh: true })`) and `recognition_types` (`getAllRecognitionTypes(uid, { forceRefresh: true })`), prunes `batch_members:${uid}:${id}` and cold `batch:${uid}:${id}` keys strictly for deleted batches, clears cold `recognition_type:${uid}:${id}` lookup keys while preserving unchanged historical `batch_members` and Base64 `recognition_templates`, removes `chil_scraper_status_${uid}`, broadcasts `notifyCrossTabCacheUpdate(uid)`, and writes the 5-minute cooldown (`recordManualSyncTimestamp(uid)`) strictly on success.
- `ScraperSettingsModal.tsx:ScraperSettingsModal`: Reads `useScraperSettings()`, resets form/feedback messages when `isOpen` changes, validates non-empty email + password client-side, renders `ErrorAlert variant="compact"` on validation or API error, disables actions while saving or disconnecting, and renders active/expired/none Impeesa session banners explaining passwordless server-encrypted (`AES-256-GCM`) cookie persistence.

## Side Effects

- `Sidebar.tsx:Sidebar`: Reads/writes `window.localStorage` (`chil_sidebar_collapsed`), registers `document` `keydown` listeners when `isMobileOpen` is `true`, and calls `openModal()` from `ScraperSettingsContext`.
- `dataSync.ts:runSelectiveDataSync`: Forces Firestore catalog reads (`batches`, `recognition_types`), prunes deleted batch caches in RAM/IndexedDB, clears `chil_scraper_status_${uid}` and updates `chil_sync_cooldown_${uid}` in `window.localStorage`, and emits cross-tab cache sync notifications.
- `ScraperSettingsModal.tsx:ScraperSettingsModal`: Calls `saveScraperSession` and `clearScraperSession` (`src/features/batches/api`) and updates `setSessionStatus` in `ScraperSettingsContext`.

## Verification

- Run: `npm test -- --run`
