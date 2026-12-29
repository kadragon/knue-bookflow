import type { LibraryAccount } from '@knue-bookflow/shared';
import { z } from 'zod';
import { createLibraryAccountRepository } from '../services/library-account-repository';
import {
  createLibraryClient,
  isLoginRejection,
} from '../services/library-client';
import {
  decryptCredentials,
  encryptCredentials,
} from '../services/library-credentials';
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
  // The reader accepts that open loans of another login block its sync.
  confirmed: z.literal(true).optional(),
});
const libraries = z.enum(['knue', 'sejong']);
const headers = { 'Cache-Control': 'no-store' };
function error(status: number, code: string) {
  return jsonResponse({ error: code }, { status, headers });
}

/** Null when the login IDs cannot be compared, for example after a disconnect. */
async function isSameSejongLogin(
  env: Env,
  repo: ReturnType<typeof createLibraryAccountRepository>,
  userId: number,
  loginId: string,
) {
  const stored = await repo.getCredentials(userId, 'sejong');
  if (!stored) return null;
  try {
    const login = await decryptCredentials(env, userId, 'sejong', stored);
    return login.loginId === loginId;
  } catch {
    // The reader must be able to replace credentials that no longer decrypt.
    return null;
  }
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
        let refuseOpenLoans = false;
        if (id === 'sejong') {
          const same = await isSameSejongLogin(
            env,
            repo,
            userId,
            input.data.loginId,
          );
          if (!('confirmed' in input.data && input.data.confirmed)) {
            refuseOpenLoans = !same;
            if (refuseOpenLoans && (await repo.hasOpenSejongLoans(userId)))
              return error(
                409,
                same === null ? 'CONFIRM_SAME_LOGIN' : 'CONFIRM_LOGIN_CHANGE',
              );
          }
          const result = await verifySejongLogin(input.data);
          if (!result.ok) {
            const rejected = result.error === 'LOGIN_REJECTED';
            if (rejected && current && current.state !== 'disconnected') {
              // Rejecting another login says nothing about the stored one.
              const unchanged =
                same === false
                  ? (await repo.get(userId, id))?.revision === revision
                  : await repo.suspendSejong(userId, revision);
              if (!unchanged) return error(409, 'ACCOUNT_CHANGED');
            }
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
        if (
          !(await repo.save(userId, id, revision, encrypted, refuseOpenLoans))
        )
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
