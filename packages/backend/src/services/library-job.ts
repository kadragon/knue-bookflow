import type { Env } from '../types';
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
export function createLibraryJob(env: Env, userId: number) {
  const repo = createLibraryAccountRepository(env.DB);
  const id = crypto.randomUUID();
  async function check() {
    if (!(await repo.extend(userId, id))) throw new InactiveLibraryJob();
  }
  async function finish(success: boolean, rejected = false) {
    const result = success ? 'success' : 'failure';
    if (!(await repo.finish(userId, id, result, rejected)))
      throw new InactiveLibraryJob();
  }
  async function start() {
    const account = await repo.claim(userId, id);
    if (!account) {
      const row = await repo.get(userId);
      if (row?.state === 'suspended')
        throw new LibraryApiError('Library account needs attention', 401);
      throw new InactiveLibraryJob();
    }
    try {
      const credentials = await decryptCredentials(
        env,
        userId,
        'knue',
        account,
      );
      const client = createLibraryClient(check);
      await client.login(credentials);
      return client;
    } catch (error) {
      await finish(false, isLoginRejection(error));
      throw error;
    }
  }
  let session: ReturnType<typeof start> | undefined;
  return {
    id,
    userId,
    check,
    async client() {
      session ??= start();
      const client = await session;
      await check();
      return client;
    },
    finish,
  };
}
