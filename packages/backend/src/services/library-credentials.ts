import { z } from 'zod';
import type { Env, LoginRequest } from '../types';

export interface EncryptedCredentials {
  ciphertext: string;
  iv: string;
  keyVersion: number;
}

type KeyBindings = Pick<Env, `LIBRARY_CREDENTIAL_KEY_V${number}`>;
type Library = 'knue' | 'sejong';
const encoder = new TextEncoder();
const login = z.object({ loginId: z.string(), password: z.string() });
const unavailable = 'Library credentials unavailable';

async function importKey(env: KeyBindings, version: number) {
  const hex = env[`LIBRARY_CREDENTIAL_KEY_V${version}`];
  if (
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !hex ||
    !/^[0-9a-f]{64}$/i.test(hex)
  ) {
    throw new Error(unavailable);
  }
  const bytes = Uint8Array.from({ length: 32 }, (_, i) =>
    Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16),
  );
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

function params(
  iv: Uint8Array,
  userId: number,
  library: Library,
  version: number,
) {
  return {
    name: 'AES-GCM',
    iv,
    additionalData: encoder.encode(JSON.stringify([userId, library, version])),
  };
}

function decode(value: string) {
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error(unavailable);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export async function encryptCredentials(
  env: KeyBindings,
  userId: number,
  library: Library,
  { loginId, password }: LoginRequest,
  keyVersion = 1,
): Promise<EncryptedCredentials> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    params(iv, userId, library, keyVersion),
    await importKey(env, keyVersion),
    encoder.encode(JSON.stringify({ loginId, password })),
  );
  return {
    ciphertext: btoa(String.fromCharCode(...new Uint8Array(ciphertext))),
    iv: btoa(String.fromCharCode(...iv)),
    keyVersion,
  };
}

export async function decryptCredentials(
  env: KeyBindings,
  userId: number,
  library: Library,
  { ciphertext, iv, keyVersion }: EncryptedCredentials,
): Promise<LoginRequest> {
  try {
    const nonce = decode(iv);
    if (nonce.length !== 12) throw new Error(unavailable);
    const plaintext = await crypto.subtle.decrypt(
      params(nonce, userId, library, keyVersion),
      await importKey(env, keyVersion),
      decode(ciphertext),
    );
    return login.parse(JSON.parse(new TextDecoder().decode(plaintext)));
  } catch {
    throw new Error(unavailable);
  }
}
