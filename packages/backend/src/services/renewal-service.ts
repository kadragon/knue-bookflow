/**
 * Book Renewal Service
 * Determines which books are eligible for renewal and processes them
 *
 * Trace: spec_id: SPEC-renewal-001, SPEC-backend-refactor-001, task_id: TASK-004, TASK-012, TASK-079
 */

import type {
  Charge,
  RenewalCandidate,
  RenewalConfig,
  RenewalResult,
} from '../types';
import {
  DEFAULT_RENEWAL_DAYS_BEFORE_DUE,
  DEFAULT_RENEWAL_MAX_COUNT,
  isDueWithinRange,
} from '../utils';
import { normalizeKstDate } from '../utils/date';
import type { BookRepository } from './book-repository';
import { LibraryApiError, type LibraryClient } from './library-client';

export type { RenewalCandidate, RenewalConfig, RenewalResult };

const DEFAULT_CONFIG: RenewalConfig = {
  maxRenewCount: DEFAULT_RENEWAL_MAX_COUNT,
  daysBeforeDue: DEFAULT_RENEWAL_DAYS_BEFORE_DUE,
};

function isRenewCountEligible(
  renewCnt: number,
  maxRenewCount: number,
): boolean {
  return renewCnt >= DEFAULT_RENEWAL_MAX_COUNT && renewCnt <= maxRenewCount;
}

/**
 * Identify books eligible for renewal based on criteria
 * @param charges - List of current charges
 * @param config - Renewal configuration
 * @returns Array of renewal candidates
 */
export function identifyRenewalCandidates(
  charges: Charge[],
  config: RenewalConfig = DEFAULT_CONFIG,
  offsetMinutes?: number,
): RenewalCandidate[] {
  const candidates: RenewalCandidate[] = [];

  for (const charge of charges) {
    if (!isRenewCountEligible(charge.renewCnt, config.maxRenewCount)) {
      continue;
    }

    // Check if due date is within threshold
    if (
      !isDueWithinRange(
        charge.dueDate,
        config.daysBeforeDue,
        config.minDaysRemaining ?? 0,
        offsetMinutes,
      )
    ) {
      continue;
    }

    candidates.push({
      charge,
      reason: `Due in ${config.daysBeforeDue} days or less, renewCnt=${charge.renewCnt}`,
    });
  }

  console.log(
    `[RenewalService] Identified ${candidates.length} renewal candidates`,
  );
  return candidates;
}

/** Only a non-5xx library answer proves the renewal was not applied. */
function isOutcomeUnknown(error: unknown): boolean {
  return !(error instanceof LibraryApiError) || error.statusCode >= 500;
}

/**
 * Renew one loan. When the response is lost, read the loan again: report the
 * renewal if the library applied it, and resend once if it did not.
 */
async function renewLoan(
  client: LibraryClient,
  charge: Charge,
): Promise<Pick<Charge, 'dueDate' | 'renewCnt'>> {
  function confirmed(data: Pick<Charge, 'renewCnt' | 'dueDate'>) {
    return (
      Number.isInteger(data?.renewCnt) &&
      data.renewCnt > charge.renewCnt &&
      typeof data.dueDate === 'string' &&
      normalizeKstDate(data.dueDate) !== undefined
    );
  }

  for (let resent = false; ; resent = true) {
    let failure: unknown;
    let retryable = false;
    try {
      const { data } = await client.renewCharge(charge.id);
      if ((data?.id === undefined || data.id === charge.id) && confirmed(data))
        return data;
      // A positive acknowledgement is never a reason to send another POST.
      failure = new LibraryApiError('Unconfirmed renewal', 502);
    } catch (error) {
      retryable = isOutcomeUnknown(error);
      if (!retryable && !resent) throw error;
      failure = error;
    }

    const current = (await client.getCharges()).find(
      ({ id }) => id === charge.id,
    );
    if (current && confirmed(current)) return current;
    if (!retryable || resent || current?.renewCnt !== charge.renewCnt)
      throw failure;
  }
}

/**
 * Process renewals for identified candidates
 * @param client - Authenticated library client
 * @param candidates - Books to renew
 * @returns Array of renewal results
 */
export async function processRenewals(
  client: LibraryClient,
  candidates: RenewalCandidate[],
): Promise<RenewalResult[]> {
  const results: RenewalResult[] = [];

  for (const candidate of candidates) {
    const { charge } = candidate;
    const title = charge.biblio.titleStatement;

    try {
      const renewed = await renewLoan(client, charge);

      results.push({
        chargeId: charge.id,
        title,
        success: true,
        newDueDate: renewed.dueDate,
        newRenewCount: renewed.renewCnt,
      });
    } catch (error) {
      const errorMessage =
        error instanceof LibraryApiError ? error.message : 'Unknown error';

      results.push({
        chargeId: charge.id,
        title,
        success: false,
        errorMessage,
      });

      console.error('[RenewalService] Renewal failed');
    }
  }

  const successCount = results.filter((r) => r.success).length;
  const failCount = results.filter((r) => !r.success).length;
  console.log(
    `[RenewalService] Completed: ${successCount} success, ${failCount} failed`,
  );

  return results;
}

/**
 * Persist renewal results to the repository.
 */
export async function logRenewalResults(
  bookRepository: BookRepository,
  results: RenewalResult[],
): Promise<void> {
  // Trace: spec_id: SPEC-backend-refactor-001, task_id: TASK-078
  for (const result of results) {
    const dueDate =
      typeof result.newDueDate === 'string'
        ? normalizeKstDate(result.newDueDate)
        : undefined;
    await bookRepository.logRenewal({
      charge_id: String(result.chargeId),
      action: 'renewal_attempt',
      status: result.success ? 'success' : 'failure',
      message: result.success
        ? dueDate
          ? `Renewed until ${dueDate}`
          : 'Renewed'
        : 'Renewal failed',
    });
  }
}

/**
 * Main function to check and process renewals
 * @param client - Authenticated library client
 * @param config - Optional renewal configuration
 * @returns Renewal results
 */
export async function checkAndRenewBooks(
  client: LibraryClient,
  charges?: Charge[],
  config?: RenewalConfig,
  offsetMinutes?: number,
): Promise<RenewalResult[]> {
  // Use provided charges to avoid duplicate fetches
  const currentCharges = charges ?? (await client.getCharges());

  if (currentCharges.length === 0) {
    console.log('[RenewalService] No borrowed books found');
    return [];
  }

  // Identify candidates
  const candidates = identifyRenewalCandidates(
    currentCharges,
    config,
    offsetMinutes,
  );

  if (candidates.length === 0) {
    console.log('[RenewalService] No books eligible for renewal');
    return [];
  }

  // Process renewals
  return processRenewals(client, candidates);
}
