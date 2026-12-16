/**
 * Every SMS provider sits behind this port. Phase 1 ships only the dry-run adapter; when RDI funds SMS,
 * one aggregator adapter (registered sender ID on MTN and Airtel, in-country processing) is added here
 * and selected with SMS_ADAPTER. No app release or schema change is needed.
 */
export interface SmsPort {
	readonly name: string;
	/** True when nothing leaves the platform; rows are marked dry_run instead of sent. */
	readonly dryRun: boolean;
	send(message: { to: string | null; body: string; reference: string }): Promise<{ providerRef: string }>;
}

export const SMS_PORT = Symbol('SMS_PORT');
