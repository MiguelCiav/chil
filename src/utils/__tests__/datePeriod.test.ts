import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  buildDatePeriodOptions,
  DATE_PERIOD_OPTIONS,
  getRecentTwoYearsLabel,
  matchesDateRange,
  selectBatchIdsForPeriod
} from '../datePeriod';

describe('datePeriod', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns true for "all" even when timestamp is empty or invalid', () => {
    expect(matchesDateRange('', 'all')).toBe(true);
    expect(matchesDateRange('invalid', 'all')).toBe(true);
  });

  it('returns false for empty or invalid timestamps on non-"all" periods', () => {
    expect(matchesDateRange('', 'this-year')).toBe(false);
    expect(matchesDateRange('not-a-date', 'this-year')).toBe(false);
    expect(matchesDateRange('', 'recent-2-years')).toBe(false);
  });

  it('evaluates predefined periods including calendar-aligned recent-2-years', () => {
    expect(matchesDateRange('2026-06-10T10:00:00.000Z', 'this-month')).toBe(true);
    expect(matchesDateRange('2026-05-10T10:00:00.000Z', 'this-month')).toBe(false);
    expect(matchesDateRange('2026-01-10T10:00:00.000Z', 'this-year')).toBe(true);
    expect(matchesDateRange('2025-12-31T23:59:59.000Z', 'this-year')).toBe(false);
    expect(matchesDateRange('2026-05-20T10:00:00.000Z', 'last-30')).toBe(true);
    expect(matchesDateRange('2026-04-01T10:00:00.000Z', 'last-30')).toBe(false);
    expect(matchesDateRange('2026-04-01T10:00:00.000Z', 'last-90')).toBe(true);

    // Calendar-year boundary check: Jan 1 of year - 1 included, Dec 31 of year - 2 excluded
    expect(matchesDateRange('2025-01-01T12:00:00.000Z', 'recent-2-years')).toBe(true);
    expect(matchesDateRange('2026-06-15T12:00:00.000Z', 'recent-2-years')).toBe(true);
    expect(matchesDateRange('2024-12-31T12:00:00.000Z', 'recent-2-years')).toBe(false);
  });

  it('evaluates custom start and end date bounds inclusively', () => {
    expect(matchesDateRange('2026-06-10T12:00:00.000Z', 'custom', '2026-06-10', '2026-06-10')).toBe(true);
    expect(matchesDateRange('2026-06-09T12:00:00.000Z', 'custom', '2026-06-10', '2026-06-10')).toBe(false);
    expect(matchesDateRange('2026-06-10T12:00:00.000Z', 'custom', '2026-06-10', '')).toBe(true);
    expect(matchesDateRange('2026-06-10T12:00:00.000Z', 'custom', '', '2026-06-10')).toBe(true);
  });

  it('builds explicit calendar-year options while keeping DATE_PERIOD_OPTIONS unchanged for /lotes', () => {
    expect(getRecentTwoYearsLabel(new Date('2026-06-15T12:00:00.000Z'))).toBe(
      '2025–2026 (Últimos 2 años)'
    );
    expect(DATE_PERIOD_OPTIONS.some((opt) => opt.value === 'recent-2-years')).toBe(false);

    const scopedOptions = buildDatePeriodOptions(new Date('2026-06-15T12:00:00.000Z'));
    expect(scopedOptions.map((opt) => opt.value)).toEqual([
      'recent-2-years',
      'all',
      'this-year',
      'this-month',
      'last-30',
      'last-90',
      'custom'
    ]);
    expect(scopedOptions[0].label).toBe('2025–2026 (Últimos 2 años)');
  });

  it('selects batch IDs for period and avoids full-history fetch on empty or endDate-only custom bounds', () => {
    const batches = [
      { id: 1, created_at: '2026-03-10T12:00:00.000Z' },
      { id: 2, created_at: '2025-05-20T12:00:00.000Z' },
      { id: 3, created_at: '2023-08-01T12:00:00.000Z' }
    ];

    expect(selectBatchIdsForPeriod(batches, 'recent-2-years')).toEqual([1, 2]);
    expect(selectBatchIdsForPeriod(batches, 'all')).toEqual([1, 2, 3]);
    expect(selectBatchIdsForPeriod(batches, 'custom', '', '')).toEqual([1, 2]);
    expect(selectBatchIdsForPeriod(batches, 'custom', '', '2023-12-31')).toEqual([1, 2]);
    expect(selectBatchIdsForPeriod(batches, 'custom', '2023', '2023-12-31')).toEqual([1, 2]);
    expect(selectBatchIdsForPeriod(batches, 'custom', '2023-01-01', '2023-12-31')).toEqual([3]);
    expect(selectBatchIdsForPeriod(batches, 'custom', '2023-01-01', '')).toEqual([1, 2, 3]);
  });
});
