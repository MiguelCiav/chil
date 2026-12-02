import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  SYNC_COOLDOWN_MS,
  SYNC_COOLDOWN_STORAGE_PREFIX,
  formatCooldownCountdown,
  getRemainingSyncCooldownMs,
  getSyncCooldownStorageKey,
  recordManualSyncTimestamp,
  subscribeSyncCooldown
} from '../syncCooldown';

describe('syncCooldown utilities', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('returns 0 when uid is missing or no cooldown timestamp is stored', () => {
    expect(getRemainingSyncCooldownMs(null)).toBe(0);
    expect(getRemainingSyncCooldownMs('')).toBe(0);
    expect(getRemainingSyncCooldownMs('u-1')).toBe(0);
  });

  it('records timestamp and computes remaining cooldown clamped to [0, SYNC_COOLDOWN_MS]', () => {
    const start = 1_700_000_000_000;
    recordManualSyncTimestamp('u-1', start);

    expect(window.localStorage.getItem(`${SYNC_COOLDOWN_STORAGE_PREFIX}u-1`)).toBe(String(start));
    expect(getRemainingSyncCooldownMs('u-1', start)).toBe(SYNC_COOLDOWN_MS);
    expect(getRemainingSyncCooldownMs('u-1', start + 60_000)).toBe(SYNC_COOLDOWN_MS - 60_000);
    expect(getRemainingSyncCooldownMs('u-1', start + SYNC_COOLDOWN_MS)).toBe(0);
    expect(getRemainingSyncCooldownMs('u-1', start + SYNC_COOLDOWN_MS + 10_000)).toBe(0);
  });

  it('handles corrupt, negative, and future timestamps safely', () => {
    window.localStorage.setItem(getSyncCooldownStorageKey('u-1'), 'not-a-number');
    expect(getRemainingSyncCooldownMs('u-1', 1_700_000_000_000)).toBe(0);

    window.localStorage.setItem(getSyncCooldownStorageKey('u-1'), '-500');
    expect(getRemainingSyncCooldownMs('u-1', 1_700_000_000_000)).toBe(0);

    // Future timestamp (clock skew) clamps to SYNC_COOLDOWN_MS instead of exceeding 5 minutes
    const now = 1_700_000_000_000;
    window.localStorage.setItem(getSyncCooldownStorageKey('u-1'), String(now + 999_999_999));
    expect(getRemainingSyncCooldownMs('u-1', now)).toBe(SYNC_COOLDOWN_MS);
  });

  it('formats countdown durations as mm:ss', () => {
    expect(formatCooldownCountdown(0)).toBe('00:00');
    expect(formatCooldownCountdown(-100)).toBe('00:00');
    expect(formatCooldownCountdown(1)).toBe('00:01');
    expect(formatCooldownCountdown(65_000)).toBe('01:05');
    expect(formatCooldownCountdown(SYNC_COOLDOWN_MS)).toBe('05:00');
    expect(formatCooldownCountdown(SYNC_COOLDOWN_MS + 50_000)).toBe('05:00');
  });

  it('notifies subscribers on matching or clear storage events across tabs', () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeSyncCooldown('u-1', onChange);

    // Unrelated key does not fire
    window.dispatchEvent(new StorageEvent('storage', { key: 'other_key', newValue: '123' }));
    expect(onChange).not.toHaveBeenCalled();

    // Matching key fires
    window.dispatchEvent(
      new StorageEvent('storage', { key: getSyncCooldownStorageKey('u-1'), newValue: '12345' })
    );
    expect(onChange).toHaveBeenCalledTimes(1);

    // Clear-all (key === null) fires
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(onChange).toHaveBeenCalledTimes(2);

    unsubscribe();
    window.dispatchEvent(
      new StorageEvent('storage', { key: getSyncCooldownStorageKey('u-1'), newValue: '99999' })
    );
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
