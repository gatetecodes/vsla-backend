import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { DryRunSmsAdapter } from './dry-run.adapter.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NOTIFICATIONS_QUEUE, NotificationsService } from './notifications.service.js';
import { SMS_PORT } from './sms.port.js';

const smsPort = { provide: SMS_PORT, useClass: DryRunSmsAdapter };

/** API side: creates outbox rows and enqueues jobs. */
@Module({
	imports: [BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE })],
	providers: [NotificationsService, smsPort],
	exports: [NotificationsService],
})
export class NotificationsModule {}

/** Worker side: also processes the queue. */
@Module({
	imports: [BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE })],
	providers: [NotificationsService, smsPort, NotificationsProcessor],
})
export class NotificationsWorkerModule {}
