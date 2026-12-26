import { createLibraryAccountRepository } from '../../services/library-account-repository';
import { encryptCredentials } from '../../services/library-credentials';
import type { Env } from '../../types';
import { OWNER_USER_ID } from '../../utils';

export const ownerLogin = { loginId: 'test-owner', password: 'test-pass' };

export async function saveOwnerAccount(env: Env) {
  env.LIBRARY_CREDENTIAL_KEY_V1 = '2a'.repeat(32);
  const repo = createLibraryAccountRepository(env.DB);
  const current = await repo.get(OWNER_USER_ID);
  const encrypted = await encryptCredentials(
    env,
    OWNER_USER_ID,
    'knue',
    ownerLogin,
  );
  if (
    !(await repo.save(OWNER_USER_ID, 'knue', current?.revision ?? 0, encrypted))
  ) {
    throw new Error('Could not seed owner account');
  }
}
