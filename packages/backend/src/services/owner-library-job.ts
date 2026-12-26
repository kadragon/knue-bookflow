import type { Env } from '../types';
import { OWNER_USER_ID } from '../utils';
import {
  createLibraryClient,
  isLoginRejection,
  LibraryApiError,
} from './index';
import { createLibraryAccountRepository } from './library-account-repository';
import { decryptCredentials } from './library-credentials';

export class InactiveLibraryJob extends LibraryApiError {
  constructor() {
    super('Library job inactive', 409);
  }
}

// One lease, one private session and one login attempt across both phases.
export function createOwnerLibraryJob(env: Env) {
  const repo = createLibraryAccountRepository(env.DB);
  const id = crypto.randomUUID();
  async function check() {
    if (!(await repo.extend(id))) throw new InactiveLibraryJob();
  }
  async function start() {
    const account = await repo.claim(id);
    if (!account) {
      const row = await repo.get(OWNER_USER_ID);
      if (!row || row.state === 'suspended')
        throw new LibraryApiError('Library account needs attention', 401);
      throw new InactiveLibraryJob();
    }
    try {
      const credentials =
        account.state === 'legacy'
          ? { loginId: env.LIBRARY_USER_ID, password: env.LIBRARY_PASSWORD }
          : await decryptCredentials(env, OWNER_USER_ID, 'knue', account);
      if (!credentials.loginId || !credentials.password)
        throw new Error('Missing legacy login');
      const client = createLibraryClient(check);
      await client.login({
        loginId: credentials.loginId,
        password: credentials.password,
      });
      return client;
    } catch (error) {
      await repo.finish(id, 'failure', isLoginRejection(error));
      throw error;
    }
  }
  let session: ReturnType<typeof start> | undefined;
  return {
    id,
    check,
    async client() {
      session ??= start();
      const client = await session;
      await check();
      return client;
    },
    async finish(success: boolean) {
      if (!(await repo.finish(id, success ? 'success' : 'failure')) && success)
        throw new InactiveLibraryJob();
    },
  };
}
