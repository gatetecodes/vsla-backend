import { Global, Module } from '@nestjs/common';
import { R2WorkerStorage } from './r2-worker.storage.js';
import { STORAGE_PORT } from './storage.port.js';

@Global()
@Module({ providers: [{ provide: STORAGE_PORT, useClass: R2WorkerStorage }], exports: [STORAGE_PORT] })
export class StorageModule {}
