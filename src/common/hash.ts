import { createHash } from 'node:crypto';

/** Stable JSON: keys sorted, so the same record always hashes the same. */
export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	const entries = Object.entries(value as Record<string, unknown>)
		.filter(([, v]) => v !== undefined)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** hash_n = sha256(hash_{n-1} + canonical(record)). Statement QR codes verify against this chain. */
export function chainHash(prevHash: string | null, record: unknown): string {
	return createHash('sha256')
		.update(prevHash ?? 'genesis')
		.update(canonicalJson(record))
		.digest('hex');
}
