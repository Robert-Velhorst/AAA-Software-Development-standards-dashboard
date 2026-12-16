import { argon2id, argon2Verify } from 'hash-wasm';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export async function hashPasswordArgon2id(password: string): Promise<string> {
  const salt = randomBytes(16);
  return argon2id({
    password,
    salt,
    parallelism: 1,
    iterations: 2,
    memorySize: 19_456,
    hashLength: 32,
    outputType: 'encoded',
  });
}

export function hashPasswordScrypt(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt}$${derived.toString('hex')}`;
}

export async function verifyPasswordHash(password: string, encodedHash: string): Promise<boolean> {
  if (encodedHash.startsWith('$argon2id$')) {
    try {
      return await argon2Verify({ password, hash: encodedHash });
    } catch {
      return false;
    }
  }
  if (encodedHash.startsWith('scrypt$')) {
    const parts = encodedHash.split('$');
    if (parts.length !== 6) return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = parts[4];
    const hex = parts[5];
    if (!salt || !hex || !Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p)) {
      return false;
    }
    const expected = Buffer.from(hex, 'hex');
    const actual = scryptSync(password, salt, expected.length, { N: n, r, p });
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
  return false;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeEqualHex(aHex: string, bHex: string): boolean {
  if (aHex.length === 0 || aHex.length !== bHex.length) return false;
  const aBuf = Buffer.from(aHex, 'utf8');
  const bBuf = Buffer.from(bHex, 'utf8');
  return aBuf.length === bBuf.length && timingSafeEqual(aBuf, bBuf);
}
