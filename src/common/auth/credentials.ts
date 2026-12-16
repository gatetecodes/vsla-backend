import { createHmac, hkdfSync, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

/** Pure helpers for secrets that are checked but never stored: passwords, one-time codes, lookup keys. */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 } as const;

function scryptAsync(password: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number }): Promise<Buffer> {
	return new Promise((resolve, reject) => scrypt(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))));
}

/** `scrypt$N$r$p$salt$hash`, all base64url. */
export async function hashPassword(password: string, salt: Buffer = Buffer.from(randomCode(16, 'hex'), 'hex')): Promise<string> {
	const key = await scryptAsync(password, salt, SCRYPT.keylen, SCRYPT);
	return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/** A fixed hash to check against when the user does not exist, so a wrong email costs the same time as a wrong password. */
export const DUMMY_PASSWORD_HASH = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
	const [kind, n, r, p, salt, hash] = stored.split('$');
	if (kind !== 'scrypt' || !salt || !hash) return false;
	const expected = Buffer.from(hash, 'base64url');
	const actual = await scryptAsync(password, Buffer.from(salt, 'base64url'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Uniformly random digits (or hex), from the CSPRNG. */
export function randomCode(length: number, alphabet: 'digits' | 'hex' = 'digits'): string {
	const chars = alphabet === 'digits' ? '0123456789' : '0123456789abcdef';
	return Array.from({ length }, () => chars[randomInt(chars.length)]).join('');
}

/** A separate key per purpose, derived from the deployment's data key, so a lookup hash never doubles as anything else. */
export function deriveKey(master: Buffer, purpose: string): Buffer {
	return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), `vsla:${purpose}`, 32));
}

export const hmac = (key: Buffer, value: string): string => createHmac('sha256', key).update(value).digest('base64url');

export function safeEqual(a: string, b: string): boolean {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Lookup form of a phone number, the same in every tenant: digits only, last nine (the national significant number
 * in Rwanda and most of the region). "078 812 3456", "+250788123456" and "250788123456" all match.
 */
export function normalisePhone(phone: string): string | null {
	const digits = phone.replace(/\D/g, '');
	return digits.length >= 9 ? digits.slice(-9) : null;
}

export const normaliseEmail = (email: string): string => email.trim().toLowerCase();
