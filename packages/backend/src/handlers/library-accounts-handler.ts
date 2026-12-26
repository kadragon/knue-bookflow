import type { LibraryAccount } from '@knue-bookflow/shared';
import { z } from 'zod';
import { createLibraryAccountRepository } from '../services/library-account-repository';
import {
  createLibraryClient,
  isLoginRejection,
} from '../services/library-client';
import { encryptCredentials } from '../services/library-credentials';
import { verifySejongLogin } from '../services/sejong-client';
import type { Env } from '../types';
import { jsonResponse } from '../utils';

const credentials = z.strictObject({
  loginId: z.string().trim().min(1).max(256),
  password: z.string().min(1).max(1024),
});
const sejongCredentials = credentials.extend({
  loginId: credentials.shape.loginId.regex(/^[a-zA-Z0-9]{3,}$/),
  password: credentials.shape.password.regex(/[^ ]/),
});
const libraries = z.enum(['knue', 'sejong']);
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
      const selected = libraries.safeParse(library);
      if (!selected.success) return error(400, 'INVALID_LIBRARY');
      const id = selected.data;
      if (request.method === 'PUT') {
        const schema = id === 'sejong' ? sejongCredentials : credentials;
        const input = schema.safeParse(await request.json().catch(() => null));
        if (!input.success) return error(400, 'INVALID_CREDENTIALS');
        const current = await repo.get(userId, id);
        const revision = current?.revision ?? 0;
        const encrypted = await encryptCredentials(env, userId, id, input.data);
        if (id === 'sejong') {
          const result = await verifySejongLogin(input.data);
          if (!result.ok) {
            const rejected = result.error === 'LOGIN_REJECTED';
            if (
              rejected &&
              current &&
              current.state !== 'disconnected' &&
              !(await repo.suspendSejong(userId, revision))
            )
              return error(409, 'ACCOUNT_CHANGED');
            return jsonResponse(
              {
                error: result.error,
                step: result.step,
                responseKind: result.responseKind,
              },
              {
                status: rejected ? 422 : 502,
                headers,
              },
            );
          }
        } else {
          try {
            await createLibraryClient().login(input.data);
          } catch (cause) {
            return isLoginRejection(cause)
              ? error(422, 'LOGIN_REJECTED')
              : error(502, 'LOGIN_UNCONFIRMED');
          }
        }
        if (!(await repo.save(userId, id, revision, encrypted)))
          return error(409, 'ACCOUNT_CHANGED');
      } else if (request.method === 'DELETE') {
        await repo.disconnect(userId, id);
      } else return error(405, 'METHOD_NOT_ALLOWED');
    } else if (request.method !== 'GET')
      return error(405, 'METHOD_NOT_ALLOWED');

    const [row, sejong] = await Promise.all([
      repo.get(userId, 'knue'),
      repo.get(userId, 'sejong'),
    ]);
    const accounts: LibraryAccount[] = [
      {
        library: 'knue',
        state: row?.state ?? 'disconnected',
        lastSyncAt: row?.lastSyncAt ?? null,
        lastSyncResult: row?.lastSyncResult ?? null,
      },
      {
        library: 'sejong',
        state: sejong?.state ?? 'disconnected',
        lastSyncAt: sejong?.lastSyncAt ?? null,
        lastSyncResult: sejong?.lastSyncResult ?? null,
        ...(sejong?.lastSyncResult === 'failure' && sejong.lastSyncReason
          ? { lastSyncReason: sejong.lastSyncReason }
          : {}),
      },
    ];
    return jsonResponse({ accounts }, { headers });
  } catch {
    return error(500, 'ACCOUNT_UNAVAILABLE');
  }
}
