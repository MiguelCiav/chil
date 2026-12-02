import type { Batch } from '../types/batch';

export type DatePeriodFilter =
  | 'recent-2-years'
  | 'all'
  | 'this-year'
  | 'this-month'
  | 'last-30'
  | 'last-90'
  | 'custom';

export interface DatePeriodOption {
  readonly value: DatePeriodFilter;
  readonly label: string;
}

export const DATE_PERIOD_OPTIONS: ReadonlyArray<DatePeriodOption> = [
  { value: 'all', label: 'Todo el histórico' },
  { value: 'this-year', label: 'Este Año' },
  { value: 'this-month', label: 'Este Mes' },
  { value: 'last-30', label: 'Últimos 30 días' },
  { value: 'last-90', label: 'Últimos 90 días' },
  { value: 'custom', label: 'Rango Personalizado' }
];

const ISO_DATE_INPUT_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDateInput(value?: string): boolean {
  if (!value || !ISO_DATE_INPUT_REGEX.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000`);
  return !Number.isNaN(parsed.getTime());
}

export function getRecentTwoYearsLabel(now: Date = new Date()): string {
  const currentYear = now.getFullYear();
  const previousYear = currentYear - 1;
  return `${previousYear}–${currentYear} (Últimos 2 años)`;
}

export function buildDatePeriodOptions(now: Date = new Date()): ReadonlyArray<DatePeriodOption> {
  return [
    { value: 'recent-2-years', label: getRecentTwoYearsLabel(now) },
    { value: 'all', label: 'Todo el histórico' },
    { value: 'this-year', label: 'Este Año' },
    { value: 'this-month', label: 'Este Mes' },
    { value: 'last-30', label: 'Últimos 30 días' },
    { value: 'last-90', label: 'Últimos 90 días' },
    { value: 'custom', label: 'Rango Personalizado' }
  ];
}

function matchesCustomDateRange(itemDate: Date, startDate: string, endDate: string): boolean {
  if (startDate && endDate) {
    const sDate = new Date(`${startDate}T00:00:00.000`);
    const eDate = new Date(`${endDate}T23:59:59.999`);
    return itemDate >= sDate && itemDate <= eDate;
  }
  if (startDate) {
    const sDate = new Date(`${startDate}T00:00:00.000`);
    return itemDate >= sDate;
  }
  if (endDate) {
    const eDate = new Date(`${endDate}T23:59:59.999`);
    return itemDate <= eDate;
  }
  return true;
}

function matchesRelativePeriod(itemDate: Date, period: string, now: Date = new Date()): boolean {
  if (period === 'recent-2-years') {
    return itemDate.getFullYear() >= now.getFullYear() - 1;
  }
  if (period === 'this-year') {
    return itemDate.getFullYear() === now.getFullYear();
  }
  if (period === 'this-month') {
    return (
      itemDate.getFullYear() === now.getFullYear() &&
      itemDate.getMonth() === now.getMonth()
    );
  }
  if (period === 'last-30') {
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    thirtyDaysAgo.setHours(0, 0, 0, 0);
    return itemDate >= thirtyDaysAgo && itemDate <= now;
  }
  if (period === 'last-90') {
    const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    ninetyDaysAgo.setHours(0, 0, 0, 0);
    return itemDate >= ninetyDaysAgo && itemDate <= now;
  }
  return true;
}

/**
 * Evaluates whether a timestamp falls within the selected predefined or custom date period.
 */
export function matchesDateRange(
  createdAt: string,
  period: string,
  startDate = '',
  endDate = '',
  now: Date = new Date()
): boolean {
  if (period === 'all') return true;
  if (!createdAt) return false;
  const itemDate = new Date(createdAt);
  if (Number.isNaN(itemDate.getTime())) return false;

  if (period === 'custom') {
    return matchesCustomDateRange(itemDate, startDate, endDate);
  }
  return matchesRelativePeriod(itemDate, period, now);
}

/**
 * Selects batch IDs matching the active date period without triggering full-history
 * loads on empty or incomplete custom date bounds.
 */
export function selectBatchIdsForPeriod(
  batches: ReadonlyArray<Pick<Batch, 'id' | 'created_at'>>,
  period: DatePeriodFilter,
  startDate = '',
  endDate = '',
  now: Date = new Date()
): number[] {
  if (period === 'all') {
    return batches.map((batch) => batch.id);
  }

  if (period === 'custom') {
    if (!isValidIsoDateInput(startDate)) {
      return batches
        .filter((batch) => matchesDateRange(batch.created_at, 'recent-2-years', '', '', now))
        .map((batch) => batch.id);
    }
    const safeEndDate = isValidIsoDateInput(endDate) ? endDate : '';
    return batches
      .filter((batch) => matchesDateRange(batch.created_at, 'custom', startDate, safeEndDate, now))
      .map((batch) => batch.id);
  }

  return batches
    .filter((batch) => matchesDateRange(batch.created_at, period, '', '', now))
    .map((batch) => batch.id);
}
