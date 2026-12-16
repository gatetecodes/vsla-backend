import {
	DUMMY_PASSWORD_HASH,
	deriveKey,
	hashPassword,
	hmac,
	normaliseEmail,
	normalisePhone,
	randomCode,
	verifyPassword,
} from './credentials.js';
import { base32Decode, base32Encode, matchTotp, otpauthUri, totpAt } from './totp.js';

describe('passwords', () => {
	it('verifies the right password and refuses a wrong one', async () => {
		const stored = await hashPassword('correct horse battery');
		expect(stored).toMatch(/^scrypt\$16384\$8\$1\$/);
		expect(await verifyPassword('correct horse battery', stored)).toBe(true);
		expect(await verifyPassword('correct horse batterY', stored)).toBe(false);
	});

	it('salts every hash and never matches the dummy hash', async () => {
		expect(await hashPassword('same')).not.toEqual(await hashPassword('same'));
		expect(await verifyPassword('', DUMMY_PASSWORD_HASH)).toBe(false);
		expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
	});
});

describe('codes and lookups', () => {
	it('makes codes of the asked length and alphabet', () => {
		expect(randomCode(6)).toMatch(/^\d{6}$/);
		expect(randomCode(16, 'hex')).toMatch(/^[0-9a-f]{16}$/);
	});

	it('matches a phone however it is written', () => {
		for (const p of ['078 812 3456', '+250 788 123 456', '250788123456', '0788-123-456']) expect(normalisePhone(p)).toBe('788123456');
		expect(normalisePhone('12345')).toBeNull();
		expect(normaliseEmail('  Alice@RDI.rw ')).toBe('alice@rdi.rw');
	});

	it('derives a different key per purpose', () => {
		const master = Buffer.alloc(32, 1);
		expect(hmac(deriveKey(master, 'phone'), 'x')).not.toEqual(hmac(deriveKey(master, 'code'), 'x'));
	});
});

describe('TOTP (RFC 6238)', () => {
	// RFC 6238 appendix B, SHA-1 seed "12345678901234567890", truncated to 6 digits.
	const secret = base32Encode(Buffer.from('12345678901234567890'));

	it('matches the RFC test vectors', () => {
		expect(totpAt(secret, Math.floor(59 / 30))).toBe('287082');
		expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
		expect(totpAt(secret, Math.floor(2000000000 / 30))).toBe('279037');
	});

	it('accepts one step of drift, returns the matched step, and refuses anything else', () => {
		const now = 1111111109 * 1000;
		const step = Math.floor(1111111109 / 30);
		expect(matchTotp(secret, '081804', now)).toBe(step);
		expect(matchTotp(secret, totpAt(secret, step - 1), now)).toBe(step - 1);
		expect(matchTotp(secret, totpAt(secret, step - 2), now)).toBeNull();
		expect(matchTotp(secret, '12345', now)).toBeNull();
	});

	it('round-trips base32 and builds an otpauth URI', () => {
		expect(base32Decode(secret).toString()).toBe('12345678901234567890');
		expect(otpauthUri(secret, 'RDI', 'a@rdi.rw')).toMatch(/^otpauth:\/\/totp\/RDI%3Aa%40rdi\.rw\?secret=/);
	});
});
