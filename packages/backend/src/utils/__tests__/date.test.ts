/**
 * Date utility tests
 * Trace: spec_id: SPEC-renewal-001, task_id: TASK-009, TASK-015, TASK-082, TASK-083
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  daysFromToday,
  formatDate,
  getTodayString,
  isDueWithinRange,
  normalizeDateString,
  normalizeKstDate,
} from '../date';

describe('date utilities', () => {
  it.each([
    ['2025-01-17T00:00:00+0900', '2025-01-17'],
    ['2025-01-17T12:00:00-0500', '2025-01-18'],
    ['2025-01-17T00:00:00+0960', undefined],
  ])(
    'validates compact offsets before converting %s to KST',
    (input, expected) => {
      expect(normalizeKstDate(input)).toBe(expected);
    },
  );

  describe('isDueWithinRange', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2025-01-15T14:30:00Z')); // 23:30 KST
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should return true when date is within [0, maxDays]', () => {
      expect(isDueWithinRange('2025-01-17', 2)).toBe(true); // 2 days away
      expect(isDueWithinRange('2025-01-15', 2)).toBe(true); // today
    });

    it('checks zoned timestamps against the KST due date used by storage', () => {
      expect(isDueWithinRange('2025-01-17T14:59:59Z', 2)).toBe(true);
      expect(isDueWithinRange('2025-01-17T15:00:00Z', 2)).toBe(false);
      expect(isDueWithinRange('2025-01-17T15:00:00+0000', 2)).toBe(false);
      expect(isDueWithinRange('2025-01-17 15:00:00', 2)).toBe(true);
      expect(isDueWithinRange('2025-01-17T00:00:00+0900', 2)).toBe(true);
      expect(isDueWithinRange('2025-01-17T15:00:00Z', 2, 0, 0)).toBe(true);
    });

    it('should return false when date is beyond maxDays', () => {
      expect(isDueWithinRange('2025-01-18', 2)).toBe(false); // 3 days away
    });

    it('should return false for past dates when minDays=0 (default)', () => {
      expect(isDueWithinRange('2025-01-14', 2)).toBe(false); // yesterday
    });

    it('should include past dates when minDays is negative', () => {
      expect(isDueWithinRange('2025-01-14', 2, -1)).toBe(true); // 1 day ago
    });

    it('should exclude dates more overdue than minDays', () => {
      expect(isDueWithinRange('2025-01-13', 2, -1)).toBe(false); // 2 days ago, minDays=-1
    });
  });

  describe('daysFromToday', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2025-01-15T14:30:00Z')); // 23:30 KST = 2025-01-15 KST
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should return 0 for today', () => {
      expect(daysFromToday('2025-01-15')).toBe(0);
    });

    it('should return positive for future dates', () => {
      expect(daysFromToday('2025-01-17')).toBe(2);
    });

    it('should return negative for past dates', () => {
      expect(daysFromToday('2025-01-14')).toBe(-1);
    });
  });

  describe('formatDate', () => {
    it('should format date as YYYY-MM-DD', () => {
      const date = new Date('2025-01-15T12:30:00Z');
      expect(formatDate(date)).toBe('2025-01-15');
    });
  });

  describe('getTodayString', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2025-01-15T15:30:00Z')); // 00:30 KST next day
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should return today as YYYY-MM-DD', () => {
      expect(getTodayString()).toBe('2025-01-16');
    });
  });

  describe('normalizeDateString', () => {
    it('should keep YYYY-MM-DD as-is', () => {
      expect(normalizeDateString('2025-12-31')).toBe('2025-12-31');
    });

    it('should normalize timestamp with space separator', () => {
      expect(normalizeDateString('2025-12-31 00:00:00')).toBe('2025-12-31');
    });

    it('should normalize ISO timestamp', () => {
      expect(normalizeDateString('2025-12-31T00:00:00Z')).toBe('2025-12-31');
    });

    it('should return original string when not matching', () => {
      expect(normalizeDateString('')).toBe('');
      expect(normalizeDateString('invalid')).toBe('invalid');
    });

    it('should return empty string for nullish values', () => {
      expect(normalizeDateString(null)).toBe('');
      expect(normalizeDateString(undefined)).toBe('');
    });
  });
});
