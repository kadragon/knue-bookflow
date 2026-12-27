import type { LibraryItem, PlannedLoanAvailability } from '../types';
import {
  AVAILABILITY_TTL_MS,
  MAX_AVAILABILITY_CACHE_SIZE,
} from '../utils/constants';
import { normalizeKstDate } from '../utils/date';
import { createLibraryClient } from './library-client';

function summarizeAvailability(items: LibraryItem[]): PlannedLoanAvailability {
  const totalItems = items.length;
  const availableItems = items.filter((item) => {
    const code = item.circulationState?.code;
    const isCharged = item.circulationState?.isCharged;
    if (isCharged === false) return true;
    if (isCharged === true) return false;
    return code === 'READY' || code === 'ON_SHELF' || code === 'AVAILABLE';
  }).length;

  const dueDates = items
    .filter((item) => {
      const code = item.circulationState?.code;
      const isCharged = item.circulationState?.isCharged;
      return (
        isCharged === true ||
        code === 'LOAN' ||
        code === 'CHARGED' ||
        code === 'CHARGE'
      );
    })
    .map((item) => normalizeKstDate(item.dueDate))
    .filter((date) => date !== undefined)
    .sort();

  const earliestDueDate = availableItems > 0 ? null : (dueDates[0] ?? null);

  return {
    status: availableItems > 0 ? 'available' : 'loaned_out',
    totalItems,
    availableItems,
    earliestDueDate,
  };
}

// Module-level LRU cache, shared by every route in the isolate.
const cache = new Map<
  number,
  { value: PlannedLoanAvailability; expiresAt: number }
>();

/**
 * Current availability of a library biblio, cached for AVAILABILITY_TTL_MS.
 * Never rejects: a failed lookup is logged, answers null and is not cached.
 */
export async function lookupAvailability(
  libraryId: number,
): Promise<PlannedLoanAvailability | null> {
  const now = Date.now();
  const cached = cache.get(libraryId);
  if (cached && cached.expiresAt > now) {
    cache.delete(libraryId);
    cache.set(libraryId, cached);
    return cached.value;
  }

  try {
    const items = await createLibraryClient().getBiblioItems(libraryId);
    const value = summarizeAvailability(items);

    if (cache.size >= MAX_AVAILABILITY_CACHE_SIZE && !cache.has(libraryId)) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(libraryId, { value, expiresAt: now + AVAILABILITY_TTL_MS });
    return value;
  } catch (error) {
    console.error(`[Availability] Lookup failed for ${libraryId}:`, error);
    return null;
  }
}
