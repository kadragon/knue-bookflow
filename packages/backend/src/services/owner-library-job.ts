import type { Env } from '../types';
import { OWNER_USER_ID } from '../utils';
import {
  createLibraryClient,
  isLoginRejection,
  LibraryApiError,
} from './index';
import { createLibraryAccountRepository } from './library-account-repository';
import { decryptCredentials } from './library-credentials';

// One lease, one private session and one login attempt across both phases.
export function createOwnerLibraryJob(env: Env) {
  const repo = createLibraryAccountRepository(env.DB);
  const id = crypto.randomUUID();
  const stale = () => new LibraryApiError('Library account unavailable', 409);
  async function check() {
    if (!(await repo.isCurrent(id))) throw stale();
  }
  async function start() {
    const account = await repo.claim(id);
    if (!account) throw stale();
    try {
      const credentials =
        account.state === 'legacy'
          ? { loginId: env.LIBRARY_USER_ID, password: env.LIBRARY_PASSWORD }
          : await decryptCredentials(env, OWNER_USER_ID, 'knue', account);
      if (!credentials.loginId || !credentials.password) throw stale();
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
    async client() {
      session ??= start();
      const client = await session;
      await check();
      return client;
    },
    async finish(success: boolean) {
      if (!(await repo.finish(id, success ? 'success' : 'failure')) && success)
        throw stale();
    },
  };
}
