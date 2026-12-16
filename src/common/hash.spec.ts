import { canonicalJson, chainHash } from './hash.js';

describe('hash chain', () => {
	it('hashes the same record the same way whatever the key order', () => {
		expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
	});

	it('changes every later hash when an earlier entry changes', () => {
		const first = chainHash(null, { amount: 2_000 });
		const tampered = chainHash(null, { amount: 20_000 });
		expect(chainHash(first, { amount: 500 })).not.toBe(chainHash(tampered, { amount: 500 }));
	});
});
