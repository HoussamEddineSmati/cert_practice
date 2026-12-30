/** Password hashes: scrypt, stored as `scrypt$N$r$p$salt$key` so that the cost can be raised later. */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { busy } from '../errors.js';

const COST = { N: 2 ** 17, r: 8, p: 1 };
const SALT_BYTES = 16;
const KEY_BYTES = 32;

/** Each hash takes about 128 MB, so only a few run at once in a process and only a few more wait. */
export const MAX_HASHING = 2;
export const MAX_WAITING = 8;
let hashing = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (hashing < MAX_HASHING) hashing += 1;
  else if (waiting.length < MAX_WAITING) await new Promise<void>((resolve) => waiting.push(resolve));
  else throw busy();
  try {
    return await work();
  } finally {
    // The place passes straight to whoever has waited longest.
    const next = waiting.shift();
    if (next) next();
    else hashing -= 1;
  }
}

function scryptKey(password: string, salt: Buffer, { N, r, p }: typeof COST, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // scrypt needs 128 * N * r bytes; the default limit is far below that.
    scrypt(password, salt, length, { N, r, p, maxmem: 256 * N * r }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

const derive = (...args: Parameters<typeof scryptKey>): Promise<Buffer> => inTurn(() => scryptKey(...args));

const encode = (salt: Buffer, key: Buffer): string =>
  ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  return encode(salt, await derive(password, salt, COST, KEY_BYTES));
}

/** Matches no password. Checking against it costs the same as a real check, so timing tells nothing. */
const NO_PASSWORD = encode(Buffer.alloc(SALT_BYTES), Buffer.alloc(KEY_BYTES));

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const [, N, r, p, salt, key] = (stored ?? NO_PASSWORD).split('$') as [string, string, string, string, string, string];
  const expected = Buffer.from(key, 'base64url');
  const actual = await derive(password, Buffer.from(salt, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) }, expected.length);
  return timingSafeEqual(actual, expected) && stored !== null;
}
