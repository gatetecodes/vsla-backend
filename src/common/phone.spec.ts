import { formatPhone, maskPhone, normalisePhone } from './phone.js';

describe('phone numbers', () => {
	it('reads a number however it is written, in the tenant country when it has no country code', () => {
		for (const p of ['078 812 3456', '0788-123-456', '788123456', '+250 788 123 456', '250788123456', '00250788123456']) {
			expect(normalisePhone(p, 'RW')).toBe('250788123456');
		}
	});

	it('keeps a foreign number with its own country code', () => {
		expect(normalisePhone('+256 772 123456', 'RW')).toBe('256772123456');
		expect(normalisePhone('256772123456', 'RW')).toBe('256772123456');
	});

	it('needs a country for a local number', () => {
		expect(normalisePhone('0788123456')).toBeNull();
		expect(normalisePhone('+250788123456')).toBe('250788123456');
	});

	it('refuses numbers that are not complete mobile numbers', () => {
		for (const p of ['12345', '0788 123', '0252 123 456', '0788 123 4567', '']) expect(normalisePhone(p, 'RW')).toBeNull();
	});

	it('formats the stored form for staff', () => {
		expect(formatPhone('250788123456')).toBe('+250 788 123 456');
		expect(formatPhone('nonsense')).toBe('nonsense');
	});

	it('shows staff only the start and the last four digits', () => {
		expect(maskPhone('250788123456')).toBe('078 *** 3456');
		expect(maskPhone('256772123456')).toBe('077 *** 3456');
		expect(maskPhone('not a phone')).toBeNull();
	});
});
