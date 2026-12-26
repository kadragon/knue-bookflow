/**
 * Note selection service for the writing practice sheet
 * Extracted from note-broadcast; no Telegram dependency.
 */

import type { Env } from '../types';
import { DAY_MS, KST_OFFSET_MINUTES } from '../utils';

import {
  createNoteSelectionRepository,
  type NoteCandidate,
  type NoteSelectionRepository,
} from './note-selection-repository';

export * from './note-selection-repository';

export const NOTE_COOLDOWN_DAYS = 7;

export interface NoteSelectionDeps {
  repository?: NoteSelectionRepository;
  randomFn?: () => number;
  /** Injected for tests; defaults to new Date() */
  now?: Date;
  cooldownDays?: number;
  /** When true, always draw + record even if today's note already exists */
  force?: boolean;
}

/**
 * Select a note candidate using weighted-random + cooldown filtering.
 * Weights: 1/(sendCount+1) — unsent notes preferred; all-in-cooldown falls back to full pool.
 */
export function selectNoteCandidate(
  candidates: NoteCandidate[],
  randomFn: () => number = Math.random,
  options?: { now?: Date; cooldownDays?: number },
): NoteCandidate | null {
  if (candidates.length === 0) {
    return null;
  }

  const now = options?.now ?? new Date();
  const cooldownDays = options?.cooldownDays ?? NOTE_COOLDOWN_DAYS;
  const threshold = now.getTime() - cooldownDays * DAY_MS;

  const eligible = candidates.filter((c) => {
    if (!c.lastSentAt) return true;
    const ts = new Date(c.lastSentAt).getTime();
    return Number.isFinite(ts) && ts < threshold;
  });

  if (eligible.length === 0) {
    console.warn(
      '[NoteSelection] All candidates in cooldown; bypassing filter',
    );
  }
  const pool = eligible.length > 0 ? eligible : candidates;

  const weights = pool.map((c) => 1 / (c.sendCount + 1));
  const total = weights.reduce((sum, w) => sum + w, 0);
  const target = randomFn() * total;

  let cumulative = 0;
  for (let i = 0; i < pool.length; i++) {
    cumulative += weights[i]!;
    if (target < cumulative) {
      return pool[i]!;
    }
  }
  return pool[pool.length - 1]!;
}

function latestDraw(
  candidates: NoteCandidate[],
  dayStartMs: number,
): NoteCandidate | null {
  // Several notes may have been drawn today after explicit redraws.
  let latest: NoteCandidate | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates) {
    if (!candidate.lastSentAt) continue;
    const time = Date.parse(candidate.lastSentAt);
    if (time >= dayStartMs && time < dayStartMs + DAY_MS && time > latestTime) {
      latestTime = time;
      latest = candidate;
    }
  }
  return latest;
}

/**
 * Draw today's practice note for a user (idempotent per KST day).
 *
 * - If candidates were already recorded today (KST), return the last one without re-recording.
 * - Otherwise, pick via selectNoteCandidate and call incrementSendCount.
 * - force=true always re-draws and records (for the "다시 뽑기" button).
 */
export async function drawPracticeNote(
  env: Env,
  userId: number,
  deps: NoteSelectionDeps = {},
): Promise<NoteCandidate | null> {
  const repository =
    deps.repository ?? createNoteSelectionRepository(env.DB as D1Database);
  const randomFn = deps.randomFn ?? Math.random;
  const now = deps.now ?? new Date();
  const force = deps.force ?? false;

  const candidates = await repository.getNoteCandidates(userId);

  if (candidates.length === 0) {
    return null;
  }

  const offset = KST_OFFSET_MINUTES * 60_000;
  const dayStartMs =
    Math.floor((now.getTime() + offset) / DAY_MS) * DAY_MS - offset;
  const current = latestDraw(candidates, dayStartMs);
  if (!force && current) return current;

  const pool =
    current && candidates.length > 1
      ? candidates.filter((candidate) => candidate !== current)
      : candidates;

  const selected = selectNoteCandidate(pool, randomFn, {
    now,
    cooldownDays: deps.cooldownDays,
  });

  if (!selected) {
    return null;
  }

  if (selected.note.id) {
    const recorded = await repository.incrementSendCount(
      userId,
      selected.note.id,
      now,
      force ? undefined : dayStartMs,
    );
    if (!recorded) {
      // Another load won the first draw, or the selected note was deleted.
      return latestDraw(await repository.getNoteCandidates(userId), dayStartMs);
    }
  }

  return selected;
}
