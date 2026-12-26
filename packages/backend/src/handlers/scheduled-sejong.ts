import { z } from 'zod';
import { createLibraryAccountRepository } from '../services/library-account-repository';
import { InactiveLibraryJob } from '../services/library-job';
import { syncSejong } from '../services/sejong-sync';
import type { Env, SyncSummary } from '../types';
import { jsonResponse } from '../utils';

export const scheduledSejongPath = '/internal/scheduled-sejong';
const endpoint = `https://sejong.internal.invalid${scheduledSejongPath}`;
const handoff = z.strictObject({
  userId: z.int().positive(),
  ticket: z.uuid(),
});

// Only the Sejong phase leaves scheduled(). The pending lease is a single-use
// capability and is distinct from the active lease held by a manual sync.
export async function dispatchSejong(env: Env, userId: number) {
  const accounts = createLibraryAccountRepository(env.DB);
  const ticket = crypto.randomUUID();
  const id = `pending:${ticket}`;
  const claim = await accounts.claim(userId, id, 'sejong');
  if (!claim) return null;
  try {
    if (!env.SELF) throw new Error('Missing Sejong service binding');
    const response = await env.SELF.fetch(
      new Request(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, ticket }),
      }),
    );
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 409) throw new InactiveLibraryJob();
      // The private route also denies tickets invalidated by an account edit.
      if (response.status === 404) {
        const current = await accounts.get(userId, 'sejong');
        if (current && current.revision !== claim.revision)
          throw new InactiveLibraryJob();
      }
      throw new Error('Scheduled Sejong sync failed');
    }
    return await response.json<SyncSummary>();
  } catch (error) {
    // After handoff only the receiver owns the lease. Never retry a login.
    await accounts.finish(
      userId,
      id,
      'failure',
      false,
      'sejong',
      'SYNC_FAILED',
    );
    throw error;
  }
}

export async function handleScheduledSejong(request: Request, env: Env) {
  const deny = () => new Response(null, { status: 404 });
  if (request.method !== 'POST' || request.url !== endpoint) return deny();
  const parsed = handoff.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return deny();
  const { userId, ticket } = parsed.data;
  try {
    const result = await syncSejong(env, userId, ticket);
    return result ? jsonResponse(result) : deny();
  } catch (error) {
    return new Response(null, {
      status: error instanceof InactiveLibraryJob ? 409 : 502,
    });
  }
}
