export const SCRAPER_STATUS_STORAGE_PREFIX = 'chil_scraper_status_';
export const SYNC_COOLDOWN_STORAGE_PREFIX = 'chil_sync_cooldown_';
export const SYNC_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes

export function getSyncCooldownStorageKey(uid: string): string {
  return `${SYNC_COOLDOWN_STORAGE_PREFIX}${uid}`;
}

/**
 * Returns remaining manual-sync cooldown milliseconds for `uid`, clamped to
 * `[0, SYNC_COOLDOWN_MS]`. Resilient to corrupt, missing, or future timestamps.
 */
export function getRemainingSyncCooldownMs(
  uid?: string | null,
  now: number = Date.now()
): number {
  if (!uid || typeof window === 'undefined' || !window.localStorage) {
    return 0;
  }

  try {
    const raw = window.localStorage.getItem(getSyncCooldownStorageKey(uid));
    if (!raw) {
      return 0;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return 0;
    }
    const elapsed = now - parsed;
    const remaining = SYNC_COOLDOWN_MS - elapsed;
    if (remaining <= 0) {
      return 0;
    }
    return Math.min(SYNC_COOLDOWN_MS, remaining);
  } catch {
    return 0;
  }
}

/**
 * Persists the latest successful manual-sync timestamp for `uid`.
 */
export function recordManualSyncTimestamp(
  uid?: string | null,
  now: number = Date.now()
): void {
  if (!uid || typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(getSyncCooldownStorageKey(uid), String(now));
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

/**
 * Formats remaining cooldown duration as `mm:ss` (rounding partial seconds up).
 */
export function formatCooldownCountdown(ms: number): string {
  const clampedMs = Math.max(0, Math.min(SYNC_COOLDOWN_MS, ms));
  const totalSeconds = Math.ceil(clampedMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Subscribes to cross-tab `localStorage` changes affecting `uid`'s sync cooldown key.
 */
export function subscribeSyncCooldown(
  uid: string | null | undefined,
  onChange: () => void
): () => void {
  if (!uid || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }

  const targetKey = getSyncCooldownStorageKey(uid);
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === targetKey) {
      onChange();
    }
  };

  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener('storage', handleStorage);
  };
}
