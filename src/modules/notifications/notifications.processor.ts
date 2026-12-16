import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { and, eq, inArray } from 'drizzle-orm';
import { TenantDb } from '../../database/database.module.js';
import { notifications } from '../../database/schema/index.js';
import { NOTIFICATIONS_QUEUE, NotificationsService } from './notifications.service.js';
import { SMS_PORT, type SmsPort } from './sms.port.js';

/** Runs in the worker process only (src/worker.ts). */
@Processor(NOTIFICATIONS_QUEUE)
export class NotificationsProcessor extends WorkerHost {
	private readonly logger = new Logger(NotificationsProcessor.name);

	constructor(
		private readonly db: TenantDb,
		private readonly service: NotificationsService,
		@Inject(SMS_PORT) private readonly sms: SmsPort,
	) {
		super();
	}

	async process(job: Job<{ tenantId: string; ids: string[] }>): Promise<void> {
		const { tenantId, ids } = job.data;
		await this.db.run(tenantId, async (tx) => {
			const rows = await tx
				.select()
				.from(notifications)
				.where(and(inArray(notifications.id, ids), eq(notifications.status, 'queued')));
			for (const row of rows) {
				const live = !this.sms.dryRun && (await this.service.smsEnabled(tx, row.groupId));
				// Phone numbers are decrypted only on the live path (PiiService), never for a dry run.
				const result = await this.sms.send({ to: null, body: row.body, reference: row.id });
				await tx
					.update(notifications)
					.set({ status: live ? 'sent' : 'dry_run', providerRef: result.providerRef, attempts: row.attempts + 1 })
					.where(eq(notifications.id, row.id));
			}
			this.logger.log(`processed ${rows.length} notifications for tenant ${tenantId}`);
		});
	}
}
