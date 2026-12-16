import { Injectable, Logger } from '@nestjs/common';
import type { SmsPort } from './sms.port.js';

/** Records what would have been sent. The notifications table then shows RDI the monthly volume to budget for. */
@Injectable()
export class DryRunSmsAdapter implements SmsPort {
	readonly name = 'dry_run';
	readonly dryRun = true;
	private readonly logger = new Logger(DryRunSmsAdapter.name);

	async send(message: { to: string | null; body: string; reference: string }) {
		this.logger.debug(`dry run ${message.reference} (${message.body.length} chars)`);
		return { providerRef: `dry-run:${message.reference}` };
	}
}
