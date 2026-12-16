import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module.js';
import { GroupsController } from './groups.controller.js';

@Module({ imports: [LedgerModule], controllers: [GroupsController] })
export class GroupsModule {}
