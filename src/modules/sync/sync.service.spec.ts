import { versionBelow } from './sync.service.js';

describe('versionBelow', () => {
	it('compares major, minor and patch numerically', () => {
		expect(versionBelow('0.9.12', '0.10.0')).toBe(true);
		expect(versionBelow('1.4.0', '1.4.0')).toBe(false);
		expect(versionBelow('2.0.0', '1.9.9')).toBe(false);
	});
});
