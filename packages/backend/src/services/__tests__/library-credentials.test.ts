import { describe, expect, it } from 'vitest';
import { decryptCredentials, encryptCredentials } from '../library-credentials';

const keys = {
  LIBRARY_CREDENTIAL_KEY_V1: 'AB'.repeat(32),
  LIBRARY_CREDENTIAL_KEY_V2: 'bc'.repeat(32),
};
const login = { loginId: 'synthetic-reader', password: ' synthetic 비밀번호 ' };

describe('library credentials', () => {
  it('encrypts both fields with a fresh 96-bit IV and a 128-bit tag on each write', async () => {
    const first = await encryptCredentials(keys, 1, 'knue', login);
    const second = await encryptCredentials(keys, 1, 'knue', login);
    expect(Object.keys(first).sort()).toEqual([
      'ciphertext',
      'iv',
      'keyVersion',
    ]);
    expect(first.keyVersion).toBe(1);
    expect(atob(first.iv)).toHaveLength(12);
    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(atob(first.ciphertext)).toHaveLength(
      new TextEncoder().encode(JSON.stringify(login)).length + 16,
    );
    await expect(decryptCredentials(keys, 1, 'knue', first)).resolves.toEqual(
      login,
    );
  });

  it('rejects changes to either the record or its owner, library and version', async () => {
    const entry = await encryptCredentials(keys, 1, 'knue', login);
    const flip = (value: string) =>
      (value[0] === 'A' ? 'B' : 'A') + value.slice(1);
    const sameKey = {
      ...keys,
      LIBRARY_CREDENTIAL_KEY_V2: keys.LIBRARY_CREDENTIAL_KEY_V1,
    };
    for (const modified of [
      { ...entry, ciphertext: flip(entry.ciphertext) },
      { ...entry, iv: flip(entry.iv) },
      { ...entry, iv: btoa('wrong length!') },
      { ...entry, keyVersion: 2 },
    ]) {
      await expect(
        decryptCredentials(sameKey, 1, 'knue', modified),
      ).rejects.toThrow('Library credentials unavailable');
    }
    await expect(decryptCredentials(keys, 2, 'knue', entry)).rejects.toThrow();
    await expect(
      decryptCredentials(keys, 1, 'sejong', entry),
    ).rejects.toThrow();
  });

  it('reads the recorded key until re-encryption under the new version is verified', async () => {
    const old = await encryptCredentials(keys, 5, 'knue', login);
    const plaintext = await decryptCredentials(keys, 5, 'knue', old);
    const rotated = await encryptCredentials(keys, 5, 'knue', plaintext, 2);
    const newOnly = {
      LIBRARY_CREDENTIAL_KEY_V2: keys.LIBRARY_CREDENTIAL_KEY_V2,
    };
    await expect(
      decryptCredentials(newOnly, 5, 'knue', rotated),
    ).resolves.toEqual(login);
    await expect(decryptCredentials(newOnly, 5, 'knue', old)).rejects.toThrow();
    await expect(
      decryptCredentials(
        { ...keys, LIBRARY_CREDENTIAL_KEY_V1: keys.LIBRARY_CREDENTIAL_KEY_V2 },
        5,
        'knue',
        old,
      ),
    ).rejects.toThrow();
  });

  it.each([undefined, '0'.repeat(63), 'g'.repeat(64), '0'.repeat(65)])(
    'fails closed for absent or malformed keys',
    async (secret) => {
      const env = { LIBRARY_CREDENTIAL_KEY_V1: secret };
      const entry = await encryptCredentials(keys, 1, 'knue', login);
      await expect(encryptCredentials(env, 1, 'knue', login)).rejects.toThrow(
        'Library credentials unavailable',
      );
      await expect(decryptCredentials(env, 1, 'knue', entry)).rejects.toThrow(
        'Library credentials unavailable',
      );
    },
  );
});
