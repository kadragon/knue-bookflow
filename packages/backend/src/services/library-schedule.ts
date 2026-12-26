import type { CronPhase, CronRunRecord, Env } from '../types';
import { OWNER_USER_ID } from '../utils';
import type { ICronRunRepository } from './cron-run-repository';
import { createLibraryAccountRepository } from './library-account-repository';

export type PhaseResult = Pick<CronRunRecord, 'status' | 'detail'>;
const DAILY_READER_CONCURRENCY = 2;

export async function measurePhase(
  phase: CronPhase,
  cronExpr: string,
  fn: () => Promise<PhaseResult>,
): Promise<CronRunRecord> {
  const start = Date.now();
  let result: PhaseResult;
  try {
    result = await fn();
  } catch {
    result = { status: 'failure', detail: 'Phase failed' };
  }
  const end = Date.now();
  return {
    ...result,
    phase,
    cron_expr: cronExpr,
    started_at: new Date(start).toISOString(),
    finished_at: new Date(end).toISOString(),
    duration_ms: end - start,
  };
}

export async function recordPhases(
  repo: ICronRunRepository,
  ...runs: CronRunRecord[]
) {
  for (const run of runs) {
    try {
      await repo.record(run);
    } catch {
      console.error(`[CronObs] record failed phase=${run.phase}`);
    }
  }
}

// A later reader's success must not hide an earlier failure in /latest.
function summarize(
  runs: CronRunRecord[],
  selectionFailed: boolean,
): CronRunRecord {
  const counts = { success: 0, failure: 0, skipped: 0 };
  let start = runs[0].started_at;
  let end = runs[0].finished_at;
  for (const run of runs) {
    counts[run.status]++;
    if (run.started_at < start) start = run.started_at;
    if (run.finished_at > end) end = run.finished_at;
  }
  return {
    ...runs[0],
    started_at: start,
    finished_at: end,
    duration_ms: Date.parse(end) - Date.parse(start),
    status:
      selectionFailed || counts.failure
        ? 'failure'
        : counts.success
          ? 'success'
          : 'skipped',
    detail: selectionFailed
      ? 'Reader selection failed'
      : `success=${counts.success} failure=${counts.failure} skipped=${counts.skipped}`,
  };
}

export async function runDailyReaders(
  env: Env,
  repo: ICronRunRepository,
  runReader: (
    userId: number,
  ) => Promise<{ renewal: CronRunRecord; sync: CronRunRecord }>,
) {
  let readers: number[];
  let selectionFailed = false;
  try {
    readers = await createLibraryAccountRepository(env.DB).listDailyUserIds();
  } catch {
    // The owner is known independently of account discovery.
    selectionFailed = true;
    readers = [OWNER_USER_ID];
  }
  const renewals: CronRunRecord[] = [];
  const syncs: CronRunRecord[] = [];
  let ownerSyncFailed = false;
  for (let i = 0; i < readers.length; i += DAILY_READER_CONCURRENCY) {
    const batch = readers.slice(i, i + DAILY_READER_CONCURRENCY);
    await Promise.all(
      batch.map(async (userId) => {
        const { renewal, sync } = await runReader(userId);
        renewals.push(renewal);
        syncs.push(sync);
        if (userId === OWNER_USER_ID)
          ownerSyncFailed = sync.status === 'failure';
      }),
    );
  }
  await recordPhases(
    repo,
    summarize(renewals, selectionFailed),
    summarize(syncs, selectionFailed),
  );
  return ownerSyncFailed;
}
