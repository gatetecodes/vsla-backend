/**
 * Background jobs: notifications now; PDF statements, reporting refresh, overdue flags and cycle-end reminders next.
 * Same image as the API, started with `node dist/worker.js`.
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { coreImports } from './app.module.js';
import { NotificationsWorkerModule } from './modules/notifications/notifications.module.js';

@Module({ imports: [...coreImports, NotificationsWorkerModule] })
class WorkerModule {}

const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();
