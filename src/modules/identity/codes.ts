import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { deriveKey, hmac, normaliseEmail, randomCode, safeEqual } from '../../common/auth/credentials.js';
import { newId } from '../../common/ids.js';
import { normalisePhone } from '../../common/phone.js';
import { activationCodes } from '../../database/schema/index.js';

/**
 * One-time codes staff hand out. `device`: 6 digits, typed with the phone number in the app, valid 30 minutes.
 * `portal`: 8 digits, typed with the work email on the portal's setup page, valid 24 hours. Only keyed hashes are
 * stored; five wrong tries kill a code; issuing a new code retires the user's previous one.
 */
export type CodePurpose = 'device' | 'portal';

export const CODE_RULES: Record<CodePurpose, { length: number; ttlMs: number }> = {
	device: { length: 6, ttlMs: 30 * 60_000 },
	portal: { length: 8, ttlMs: 24 * 60 * 60_000 },
};
export const MAX_CODE_ATTEMPTS = 5;

// biome-ignore lint/suspicious/noExplicitAny: works with a drizzle database or a transaction over any schema
type Q = NodePgDatabase<any>;

export interface CodeKeys {
	lookup: Buffer;
	code: Buffer;
}

export const codeKeys = (master: Buffer): CodeKeys => ({
	lookup: deriveKey(master, 'activation-lookup'),
	code: deriveKey(master, 'activation-code'),
});

/**
 * The lookup key for a phone (device codes) or email (portal codes); null if the value cannot be one. A phone must carry
 * its country code (`250788123456`): callers read local numbers in the tenant's country first (`normalisePhone`).
 */
export function lookupHash(keys: CodeKeys, purpose: CodePurpose, value: string): string | null {
	const norm = purpose === 'device' ? normalisePhone(value) : normaliseEmail(value);
	return norm ? hmac(keys.lookup, `${purpose}:${norm}`) : null;
}

const codeHash = (keys: CodeKeys, id: string, code: string) => hmac(keys.code, `${id}:${code}`);

export async function issueCode(
	q: Q,
	keys: CodeKeys,
	input: { tenantId: string; userId: string; purpose: CodePurpose; lookupValue: string; createdByUserId?: string | undefined },
	now = new Date(),
): Promise<{ code: string; expiresAt: Date }> {
	const lookup = lookupHash(keys, input.purpose, input.lookupValue);
	if (!lookup) throw new Error(`cannot issue a ${input.purpose} code: invalid ${input.purpose === 'device' ? 'phone' : 'email'}`);
	await q
		.update(activationCodes)
		.set({ expiresAt: now })
		.where(and(eq(activationCodes.userId, input.userId), eq(activationCodes.purpose, input.purpose), isNull(activationCodes.usedAt)));
	const id = newId();
	const code = randomCode(CODE_RULES[input.purpose].length);
	const expiresAt = new Date(now.getTime() + CODE_RULES[input.purpose].ttlMs);
	await q.insert(activationCodes).values({
		id,
		tenantId: input.tenantId,
		userId: input.userId,
		purpose: input.purpose,
		lookupHash: lookup,
		codeHash: codeHash(keys, id, code),
		expiresAt,
		createdByUserId: input.createdByUserId,
	});
	return { code, expiresAt };
}

export type ConsumeResult =
	| { ok: true; tenantId: string; userId: string }
	| { ok: false; reason: 'invalid_code' | 'code_expired' | 'too_many_attempts' };

/** Checks a code and marks it used, exactly once even under concurrent requests. `lookupValues`: every reading of what was typed. */
export async function consumeCode(
	q: Q,
	keys: CodeKeys,
	purpose: CodePurpose,
	lookupValues: string[],
	code: string,
	now = new Date(),
): Promise<ConsumeResult> {
	const lookups = [...new Set(lookupValues.map((v) => lookupHash(keys, purpose, v)).filter((h): h is string => h !== null))];
	if (!lookups.length) return { ok: false, reason: 'invalid_code' };
	const rows = await q
		.select()
		.from(activationCodes)
		.where(and(inArray(activationCodes.lookupHash, lookups), eq(activationCodes.purpose, purpose), isNull(activationCodes.usedAt)))
		.orderBy(desc(activationCodes.createdAt))
		.limit(5);
	const match = rows.find((r) => safeEqual(r.codeHash, codeHash(keys, r.id, code)));
	const live = rows.filter((r) => r.expiresAt > now && r.attempts < MAX_CODE_ATTEMPTS);

	if (!match || match.expiresAt <= now || match.attempts >= MAX_CODE_ATTEMPTS) {
		if (live.length && (!match || match.expiresAt > now)) {
			await q
				.update(activationCodes)
				.set({ attempts: sql`${activationCodes.attempts} + 1` })
				.where(
					inArray(
						activationCodes.id,
						live.map((r) => r.id),
					),
				);
		}
		if (match && match.attempts >= MAX_CODE_ATTEMPTS) return { ok: false, reason: 'too_many_attempts' };
		if (match) return { ok: false, reason: 'code_expired' };
		const spent = rows.some((r) => r.expiresAt > now && r.attempts + 1 >= MAX_CODE_ATTEMPTS);
		return { ok: false, reason: spent ? 'too_many_attempts' : 'invalid_code' };
	}

	const [used] = await q
		.update(activationCodes)
		.set({ usedAt: now })
		.where(and(eq(activationCodes.id, match.id), isNull(activationCodes.usedAt), lt(activationCodes.attempts, MAX_CODE_ATTEMPTS)))
		.returning({ tenantId: activationCodes.tenantId, userId: activationCodes.userId });
	return used ? { ok: true, ...used } : { ok: false, reason: 'invalid_code' };
}
