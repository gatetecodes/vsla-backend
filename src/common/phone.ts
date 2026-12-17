import { parsePhoneNumberFromString } from 'libphonenumber-js/mobile';

/**
 * Phone numbers, the same rules as the portal's `PhoneInput` and the app's `PhoneField`: any country, mobile numbers
 * only, stored and looked up as the calling code plus the national number, digits only (`250788123456`).
 *
 * A number written without its country code ("0788 123 456", "788123456") is read in `defaultCountry`, the tenant's
 * country; "+250 788 123 456", "00250…" and "250788123456" carry their own. Null when it is not a valid mobile number.
 */
export function normalisePhone(value: string, defaultCountry?: string): string | null {
	const raw = value.trim();
	const digits = raw.replace(/\D/g, '');
	if (digits.length < 6) return null;
	const candidates: string[] = [];
	if (raw.startsWith('+')) candidates.push(`+${digits}`);
	else if (digits.startsWith('00')) candidates.push(`+${digits.slice(2)}`);
	else {
		if (defaultCountry) candidates.push(digits);
		if (!digits.startsWith('0')) candidates.push(`+${digits}`);
	}
	for (const candidate of candidates) {
		const parsed = candidate.startsWith('+')
			? parsePhoneNumberFromString(candidate)
			: parsePhoneNumberFromString(candidate, defaultCountry as Parameters<typeof parsePhoneNumberFromString>[1]);
		if (parsed?.isValid()) return `${parsed.countryCallingCode}${parsed.nationalNumber}`;
	}
	return null;
}

/** For staff screens and logs: `250788123456` → `+250 788 123 456`. Anything that does not parse is shown as stored. */
export function formatPhone(stored: string): string {
	return parsePhoneNumberFromString(`+${stored}`)?.formatInternational() ?? stored;
}
