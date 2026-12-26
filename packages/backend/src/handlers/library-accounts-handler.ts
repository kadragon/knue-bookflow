import type { LibraryAccount } from '@knue-bookflow/shared';
import { z } from 'zod';
import { createLibraryAccountRepository } from '../services/library-account-repository';
import {
  createLibraryClient,
  isLoginRejection,
} from '../services/library-client';
import { encryptCredentials } from '../services/library-credentials';
import type { Env } from '../types';
import { jsonResponse } from '../utils';

const credentials = z.strictObject({
  loginId: z.string().trim().min(1).max(256),
  password: z.string().min(1).max(1024),
});
const headers = { 'Cache-Control': 'no-store' };
function error(status: number, code: string) {
  return jsonResponse({ error: code }, { status, headers });
}

export async function handleLibraryAccounts(
  request: Request,
  env: Env,
  userId: number,
  library?: string,
) {
  const repo = createLibraryAccountRepository(env.DB);
  try {
    if (library !== undefined) {
      if (!z.literal('knue').safeParse(library).success)
        return error(400, 'INVALID_LIBRARY');
      if (request.method === 'PUT') {
        const input = credentials.safeParse(
          await request.json().catch(() => null),
        );
        if (!input.success) return error(400, 'INVALID_CREDENTIALS');
        const revision = (await repo.get(userId))?.revision ?? 0;
        const encrypted = await encryptCredentials(
          env,
          userId,
          'knue',
          input.data,
        );
        try {
          await createLibraryClient().login(input.data);
        } catch (cause) {
          return isLoginRejection(cause)
            ? error(422, 'LOGIN_REJECTED')
            : error(502, 'LOGIN_UNCONFIRMED');
        }
        if (!(await repo.save(userId, revision, encrypted)))
          return error(409, 'ACCOUNT_CHANGED');
      } else if (request.method === 'DELETE') {
        await repo.disconnect(userId);
      } else return error(405, 'METHOD_NOT_ALLOWED');
    } else if (request.method !== 'GET')
      return error(405, 'METHOD_NOT_ALLOWED');

    const row = await repo.get(userId);
    const accounts: LibraryAccount[] = [
      {
        library: 'knue',
        state: row?.state ?? 'disconnected',
        lastSyncAt: row?.lastSyncAt ?? null,
        lastSyncResult: row?.lastSyncResult ?? null,
      },
      {
        library: 'sejong',
        state: 'unavailable',
        lastSyncAt: null,
        lastSyncResult: null,
      },
    ];
    return jsonResponse({ accounts }, { headers });
  } catch {
    return error(500, 'ACCOUNT_UNAVAILABLE');
  }
}
