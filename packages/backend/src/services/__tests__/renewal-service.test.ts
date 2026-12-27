/**
 * Renewal service tests
 * Trace: spec_id: SPEC-renewal-001, task_id: TASK-009, TASK-012
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Charge, RenewalResult } from '../../types';
import {
  DEFAULT_RENEWAL_DAYS_BEFORE_DUE,
  DEFAULT_RENEWAL_MAX_COUNT,
} from '../../utils';
import type { BookRepository } from '../book-repository';
import { LibraryApiError, type LibraryClient } from '../library-client';
import {
  checkAndRenewBooks,
  identifyRenewalCandidates,
  logRenewalResults,
  processRenewals,
  type RenewalConfig,
} from '../renewal-service';

// Mock charge factory
function createMockCharge(
  overrides: Partial<{
    id: number;
    renewCnt: number;
    chargeDate: string;
    dueDate: string;
    title: string;
  }>,
): Charge {
  return {
    id: overrides.id ?? 1,
    barcode: '123456',
    biblio: {
      id: 1,
      titleStatement: overrides.title ?? 'Test Book',
      isbn: '9781234567890',
      thumbnail: null,
    },
    branch: {
      id: 1,
      name: 'Test Library',
      alias: 'Test',
      libraryCode: '123456',
      sortOrder: 1,
    },
    callNo: '000.00',
    chargeDate: overrides.chargeDate ?? '2025-01-01',
    dueDate: overrides.dueDate ?? '2025-01-15',
    overdueDays: 0,
    renewCnt: overrides.renewCnt ?? 0,
    holdCnt: 0,
    isMediaCharge: false,
    supplementNote: null,
    isRenewed: false,
    isRenewable: true,
  };
}

describe('renewal service', () => {
  describe('logRenewalResults', () => {
    it('keeps upstream details out of the persistent renewal log', async () => {
      const logRenewal = vi.fn();
      await logRenewalResults({ logRenewal } as unknown as BookRepository, [
        {
          chargeId: 1,
          title: 'private-title',
          success: true,
          newDueDate: 'private-date',
        },
        {
          chargeId: 2,
          title: 'private-title',
          success: false,
          errorMessage: 'private-response',
        },
      ]);
      expect(logRenewal.mock.calls.map(([entry]) => entry.message)).toEqual([
        'Renewed',
        'Renewal failed',
      ]);
      expect(JSON.stringify(logRenewal.mock.calls)).not.toContain('private-');
    });
    // Trace: spec_id: SPEC-backend-refactor-001, task_id: TASK-078
    it('logs each renewal result using the repository', async () => {
      const results: RenewalResult[] = [
        {
          chargeId: 1,
          title: 'First',
          success: true,
          newDueDate: '2025-01-20',
          newRenewCount: 1,
        },
        {
          chargeId: 2,
          title: 'Second',
          success: false,
          errorMessage: 'Denied: private-name',
        },
      ];

      const mockRepository = {
        logRenewal: vi.fn().mockResolvedValue(undefined),
        db: undefined,
        saveBook: vi.fn(),
        updateReadStatus: vi.fn(),
        findByChargeId: vi.fn(),
      };

      await logRenewalResults(
        mockRepository as unknown as BookRepository,
        results,
      );

      expect(mockRepository.logRenewal).toHaveBeenCalledTimes(2);
      expect(mockRepository.logRenewal).toHaveBeenCalledWith({
        charge_id: '1',
        action: 'renewal_attempt',
        status: 'success',
        message: 'Renewed until 2025-01-20',
      });
      expect(mockRepository.logRenewal).toHaveBeenCalledWith({
        charge_id: '2',
        action: 'renewal_attempt',
        status: 'failure',
        message: 'Renewal failed',
      });
    });
  });

  describe('identifyRenewalCandidates', () => {
    it('does not renew an invalid due timestamp by its date prefix', async () => {
      const client = { renewCharge: vi.fn() } as unknown as LibraryClient;
      const charges = [
        createMockCharge({ dueDate: '2025-01-15T15:00:00+2500' }),
      ];

      expect(await checkAndRenewBooks(client, charges)).toEqual([]);
      expect(client.renewCharge).not.toHaveBeenCalled();
    });
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2025-01-13')); // 2 days before default due date
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should identify books due within threshold with no renewals', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-15', renewCnt: 0 }), // 2 days - eligible
        createMockCharge({ id: 2, dueDate: '2025-01-14', renewCnt: 0 }), // 1 day - eligible
      ];

      const candidates = identifyRenewalCandidates(charges);

      expect(candidates).toHaveLength(2);
      expect(candidates[0].charge.id).toBe(1);
      expect(candidates[1].charge.id).toBe(2);
    });

    it('should skip books already renewed', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-15', renewCnt: 1 }), // already renewed
        createMockCharge({ id: 2, dueDate: '2025-01-15', renewCnt: 0 }), // eligible
      ];

      const candidates = identifyRenewalCandidates(charges);

      expect(candidates).toHaveLength(1);
      expect(candidates[0].charge.id).toBe(2);
    });

    it('should skip books when renewCnt is negative', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-14', renewCnt: -1 }), // 1 day but invalid renewCnt
      ];

      const candidates = identifyRenewalCandidates(charges);

      expect(candidates).toHaveLength(0);
    });

    it('should skip books with due date beyond threshold', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-20', renewCnt: 0 }), // 7 days away
        createMockCharge({ id: 2, dueDate: '2025-01-15', renewCnt: 0 }), // 2 days - eligible
      ];

      const candidates = identifyRenewalCandidates(charges);

      expect(candidates).toHaveLength(1);
      expect(candidates[0].charge.id).toBe(2);
    });

    it('should use custom config', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-15', renewCnt: 1 }), // 1 renewal
        createMockCharge({ id: 2, dueDate: '2025-01-18', renewCnt: 0 }), // 5 days away
      ];

      const config: RenewalConfig = {
        maxRenewCount: 1, // Allow up to 1 renewal
        daysBeforeDue: 5, // 5 days threshold
      };

      const candidates = identifyRenewalCandidates(charges, config);

      expect(candidates).toHaveLength(2);
    });

    it('should skip negative renewCnt even with custom config', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-15', renewCnt: -1 }),
      ];

      const config: RenewalConfig = {
        maxRenewCount: 1,
        daysBeforeDue: 5,
      };

      const candidates = identifyRenewalCandidates(charges, config);

      expect(candidates).toHaveLength(0);
    });

    it('should return empty array when no eligible books', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-20', renewCnt: 0 }), // too far
        createMockCharge({ id: 2, dueDate: '2025-01-15', renewCnt: 1 }), // already renewed
      ];

      const candidates = identifyRenewalCandidates(charges);

      expect(candidates).toHaveLength(0);
    });

    it('should exclude overdue books when minDaysRemaining defaults to 0', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-12', renewCnt: 0 }), // 1 day overdue
      ];

      const candidates = identifyRenewalCandidates(charges);

      expect(candidates).toHaveLength(0);
    });

    it('should include books 1 day overdue when minDaysRemaining is -1', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-12', renewCnt: 0 }), // 1 day overdue
      ];

      const config: RenewalConfig = {
        maxRenewCount: DEFAULT_RENEWAL_MAX_COUNT,
        daysBeforeDue: DEFAULT_RENEWAL_DAYS_BEFORE_DUE,
        minDaysRemaining: -1,
      };

      const candidates = identifyRenewalCandidates(charges, config);

      expect(candidates).toHaveLength(1);
      expect(candidates[0].charge.id).toBe(1);
    });

    it('should not include books 2 days overdue when minDaysRemaining is -1', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-11', renewCnt: 0 }), // 2 days overdue
      ];

      const config: RenewalConfig = {
        maxRenewCount: DEFAULT_RENEWAL_MAX_COUNT,
        daysBeforeDue: DEFAULT_RENEWAL_DAYS_BEFORE_DUE,
        minDaysRemaining: -1,
      };

      const candidates = identifyRenewalCandidates(charges, config);

      expect(candidates).toHaveLength(0);
    });

    it('should include reason in candidate', () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-15', renewCnt: 0 }),
      ];

      const candidates = identifyRenewalCandidates(charges);

      expect(candidates[0].reason).toContain('renewCnt=0');
    });
  });

  describe('processRenewals', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2025-01-13'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should return updated dueDate and renewCnt in result after successful renewal', async () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-15', renewCnt: 0 }),
      ];
      const candidates = identifyRenewalCandidates(charges);

      const mockClient = {
        renewCharge: vi.fn().mockResolvedValue({
          success: true,
          code: 'success',
          message: 'ok',
          data: {
            id: 1,
            renewCnt: 1,
            dueDate: '2025-01-22',
          },
        }),
      } as unknown as Parameters<typeof processRenewals>[0];

      const results = await processRenewals(mockClient, candidates);

      expect(results[0].newDueDate).toBe('2025-01-22');
      expect(results[0].newRenewCount).toBe(1);
      expect(charges[0].dueDate).toBe('2025-01-15');
      expect(charges[0].renewCnt).toBe(0);
    });

    describe('when the renewal response needs confirmation', () => {
      const charge = createMockCharge({
        id: 1,
        dueDate: '2025-01-15',
        renewCnt: 0,
      });
      const renewed = { ...charge, dueDate: '2025-01-22', renewCnt: 1 };
      const lost = new TypeError('fetch failed');
      const refusal = new LibraryApiError('Renewal failed: refused', 400);
      const renewCharge = vi.fn();
      const getCharges = vi.fn();
      const run = () =>
        processRenewals(
          { renewCharge, getCharges } as unknown as Parameters<
            typeof processRenewals
          >[0],
          [{ charge, reason: 'due' }],
        );

      beforeEach(() => {
        renewCharge.mockReset();
        getCharges.mockReset();
      });

      it.each([
        { name: 'a network error', error: lost },
        {
          name: 'a 5xx answer',
          error: new LibraryApiError('Renewal failed with status 503', 503),
        },
      ])(
        'reports success without resending when the loan was renewed ($name)',
        async ({ error }) => {
          // Resending would be refused, as the library already renewed the loan.
          renewCharge.mockRejectedValueOnce(error).mockRejectedValue(refusal);
          getCharges.mockResolvedValue([renewed]);

          const [result] = await run();

          expect(result).toMatchObject({
            success: true,
            newDueDate: '2025-01-22',
            newRenewCount: 1,
          });
          expect(renewCharge).toHaveBeenCalledTimes(1);
        },
      );

      it('does not credit a different loan when the target disappeared', async () => {
        renewCharge.mockRejectedValue(lost);
        getCharges.mockResolvedValue([{ ...renewed, id: 2 }]);

        expect(await run()).toMatchObject([{ chargeId: 1, success: false }]);
        expect(renewCharge).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['unchanged count', { ...renewed, renewCnt: 0 }],
        ['different loan', { ...renewed, id: 2 }],
        ['invalid due date', { ...renewed, dueDate: '2025-02-30' }],
      ])(
        'does not report or repeat an unconfirmed success (%s)',
        async (_, data) => {
          renewCharge.mockResolvedValue({ success: true, data });
          getCharges.mockResolvedValue([charge]);

          expect(await run()).toMatchObject([{ chargeId: 1, success: false }]);
          expect(renewCharge).toHaveBeenCalledTimes(1);
        },
      );

      it('recovers an incomplete success from the matching loan without resending', async () => {
        renewCharge.mockResolvedValue({ success: true, data: {} });
        getCharges.mockResolvedValue([renewed]);

        expect(await run()).toMatchObject([
          {
            chargeId: 1,
            success: true,
            newRenewCount: 1,
            newDueDate: renewed.dueDate,
          },
        ]);
        expect(renewCharge).toHaveBeenCalledTimes(1);
      });

      it('resends once when the loan was not renewed', async () => {
        renewCharge
          .mockRejectedValueOnce(lost)
          .mockResolvedValueOnce({ data: renewed });
        getCharges.mockResolvedValue([charge]);

        const [result] = await run();

        expect(result).toMatchObject({ success: true, newRenewCount: 1 });
        expect(renewCharge).toHaveBeenCalledTimes(2);
      });

      it('reads the loan again when the resend is refused', async () => {
        renewCharge.mockRejectedValueOnce(lost).mockRejectedValueOnce(refusal);
        getCharges
          .mockResolvedValueOnce([charge])
          .mockResolvedValueOnce([renewed]);

        const [result] = await run();

        expect(result).toMatchObject({ success: true, newRenewCount: 1 });
        expect(renewCharge).toHaveBeenCalledTimes(2);
      });

      it('reports the refusal when the loan is still not renewed', async () => {
        renewCharge.mockRejectedValueOnce(lost).mockRejectedValueOnce(refusal);
        getCharges.mockResolvedValue([charge]);

        const [result] = await run();

        expect(result).toMatchObject({
          success: false,
          errorMessage: 'Renewal failed: refused',
        });
        expect(renewCharge).toHaveBeenCalledTimes(2);
      });

      it('reports failure without resending when the loan cannot be read', async () => {
        renewCharge.mockRejectedValue(lost);
        getCharges.mockRejectedValue(new Error('library down'));

        const [result] = await run();

        expect(result.success).toBe(false);
        expect(renewCharge).toHaveBeenCalledTimes(1);
      });

      it('does not read the loans after a plain refusal', async () => {
        renewCharge.mockRejectedValue(refusal);

        const [result] = await run();

        expect(result.success).toBe(false);
        expect(renewCharge).toHaveBeenCalledTimes(1);
        expect(getCharges).not.toHaveBeenCalled();
      });
    });
  });

  describe('checkAndRenewBooks', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2025-01-13'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should not fetch charges when provided', async () => {
      const charges = [
        createMockCharge({ id: 1, dueDate: '2025-01-15', renewCnt: 0 }),
      ];

      const mockClient = {
        getCharges: vi.fn(),
        renewCharge: vi.fn().mockResolvedValue({
          success: true,
          code: 'success',
          message: 'ok',
          data: {
            id: 1,
            renewCnt: 1,
            dueDate: '2025-01-22',
          },
        }),
      } as unknown as Parameters<typeof processRenewals>[0];

      await checkAndRenewBooks(
        mockClient as Parameters<typeof checkAndRenewBooks>[0],
        charges,
      );

      expect(mockClient.getCharges).not.toHaveBeenCalled();
      expect(charges[0].dueDate).toBe('2025-01-15');
      expect(charges[0].renewCnt).toBe(0);
    });
  });
});
