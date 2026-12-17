import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module.js';
import { GroupLookupsController, GroupsController } from './groups.controller.js';
import { GroupsService } from './groups.service.js';

@Module({ imports: [LedgerModule], controllers: [GroupsController, GroupLookupsController], providers: [GroupsService] })
export class GroupsModule {}
