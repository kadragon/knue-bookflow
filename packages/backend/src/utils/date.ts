/**
 * Date utility functions
 * Trace: spec_id: SPEC-renewal-001, SPEC-backend-refactor-001, task_id: TASK-004, TASK-015, TASK-079, TASK-082, TASK-083
 */

import { z } from 'zod';
import { DAY_MS, KST_OFFSET_MINUTES } from './constants';

const isoDate = z.iso.date();
const isoDateTime = z.iso.datetime({ local: true, offset: true });

function zoneDayNumber(ms: number, offsetMinutes: number): number {
  return Math.floor((ms + offsetMinutes * 60 * 1000) / DAY_MS);
}

/**
 * Normalize date strings to YYYY-MM-DD when possible.
 * Accepts values like "YYYY-MM-DD", "YYYY-MM-DD HH:mm:ss", or ISO timestamps.
 */
export function normalizeDateString(value: string | null | undefined): string {
  if (!value) {
    return '';
  }
  const trimmed = value.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : trimmed;
}

function libraryTimestamp(date: string): number | undefined {
  const timestamp = date
    .replace(' ', 'T')
    .replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  if (!isoDateTime.safeParse(timestamp).success) return undefined;
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp);
  const time = Date.parse(zoned ? timestamp : `${timestamp}+09:00`);
  return Number.isFinite(time) ? time : undefined;
}

// Older rows stored either a full timestamp or its unconverted date prefix.
// Preserve the exact instant when both sides still have a time.
export function matchesCheckoutDate(stored: string, history: string): boolean {
  const day = normalizeKstDate(history);
  if (!day) return false;
  if (stored === day || stored === normalizeDateString(history)) return true;
  if (history.trim() === day) return normalizeKstDate(stored) === day;
  const time = libraryTimestamp(stored.trim());
  return time !== undefined && time === libraryTimestamp(history.trim());
}

/**
 * Interpret date-only and local library values as KST, converting timestamps
 * that carry an explicit timezone before extracting the calendar date.
 */
export function normalizeKstDate(
  value: string | null | undefined,
): string | undefined {
  if (!value) return undefined;
  const date = value.trim();
  if (isoDate.safeParse(date).success) return date;

  const time = libraryTimestamp(date);
  if (time === undefined) return undefined;
  const kstDate = formatDate(new Date(time + KST_OFFSET_MINUTES * 60_000));
  if (isoDate.safeParse(kstDate).success) return kstDate;
}

/**
 * Check if a date is within a range of days from today
 * @param dateString - Date string in YYYY-MM-DD format
 * @param maxDays - Maximum days in future (upper bound, inclusive)
 * @param minDays - Minimum days (lower bound, inclusive; negative = past days allowed)
 * @param offsetMinutes - Timezone offset in minutes (default KST +540)
 * @returns true if date is within [minDays, maxDays] from today
 */
export function isDueWithinRange(
  dateString: string,
  maxDays: number,
  minDays = 0,
  offsetMinutes = KST_OFFSET_MINUTES,
): boolean {
  const normalized =
    offsetMinutes === KST_OFFSET_MINUTES
      ? normalizeKstDate(dateString)
      : normalizeDateString(dateString);
  if (!normalized) return false;
  const targetMs = new Date(`${normalized}T00:00:00Z`).getTime();
  const target = zoneDayNumber(targetMs, offsetMinutes);
  const today = zoneDayNumber(Date.now(), offsetMinutes);

  const diff = target - today;
  return diff >= minDays && diff <= maxDays;
}

/**
 * Return the number of days from today to a given date (KST)
 * @param dateString - Date string in YYYY-MM-DD format
 * @param offsetMinutes - Timezone offset in minutes (default KST +540)
 * @returns Positive = future, 0 = today, negative = past
 */
export function daysFromToday(
  dateString: string,
  offsetMinutes = KST_OFFSET_MINUTES,
): number {
  const normalized = normalizeDateString(dateString);
  const targetMs = new Date(`${normalized}T00:00:00Z`).getTime();
  const target = zoneDayNumber(targetMs, offsetMinutes);
  const today = zoneDayNumber(Date.now(), offsetMinutes);
  return target - today;
}

/**
 * Format date to YYYY-MM-DD string
 * @param date - Date object
 * @returns Formatted date string
 */
export function formatDate(date: Date): string {
  return date.toISOString().split('T')[0];
}

/**
 * Get today's date as YYYY-MM-DD string
 * @param offsetMinutes - Timezone offset in minutes (default KST +540)
 * @returns Today's date string
 */
export function getTodayString(offsetMinutes = KST_OFFSET_MINUTES): string {
  const shifted = new Date(Date.now() + offsetMinutes * 60 * 1000);
  return formatDate(shifted);
}
