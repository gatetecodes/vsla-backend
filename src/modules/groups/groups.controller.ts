import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { ACCOUNTS, booksDifference } from '@vsla/rules';
import { and, count, eq, max } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentPrincipal, Roles } from '../../common/auth/decorators.js';
import type { Principal } from '../../common/auth/principal.js';
import { ScopeService } from '../../common/auth/scope.service.js';
import { TenantDb } from '../../database/database.module.js';
import { flags, ledgerEntries, members } from '../../database/schema/index.js';
import { LedgerService } from '../ledger/ledger.service.js';
import {
	areasQuerySchema,
	areasSchema,
	assignFieldOfficerResultSchema,
	assignFieldOfficerSchema,
	createGroupSchema,
	groupCreatedSchema,
	groupListQuerySchema,
	groupListSchema,
	groupSchema,
	groupSummarySchema,
	programmesSchema,
	updateGroupSchema,
} from './groups.schemas.js';
import { GroupsService } from './groups.service.js';

@ApiTags('groups')
@ApiBearerAuth()
@Controller('v1/groups')
export class GroupsController {
	constructor(
		private readonly db: TenantDb,
		private readonly scope: ScopeService,
		private readonly ledger: LedgerService,
		private readonly groups: GroupsService,
	) {}

	/** Groups the caller can see (all of them for admins and programme staff), filtered and a page at a time. */
	@Get()
	@ApiOkResponse({ standardSchema: groupListSchema })
	list(@CurrentPrincipal() p: Principal, @Query({ schema: groupListQuerySchema }) q: z.infer<typeof groupListQuerySchema>) {
		return this.groups.list(p, q);
	}

	/** Registers a group in `setup`; its constitution, members and opening balances come from the app (screens 06–14). */
	@Post()
	@Roles('admin', 'programme_staff', 'field_officer')
	@ApiOkResponse({ standardSchema: groupCreatedSchema })
	create(@CurrentPrincipal() p: Principal, @Body({ schema: createGroupSchema }) body: z.infer<typeof createGroupSchema>) {
		return this.groups.create(p, body);
	}

	/** Hands several groups to one field officer, or to none; the previous officer loses access to them at once. */
	@Post('field-officer')
	@Roles('admin', 'programme_staff')
	@ApiOkResponse({ standardSchema: assignFieldOfficerResultSchema })
	assignFieldOfficer(
		@CurrentPrincipal() p: Principal,
		@Body({ schema: assignFieldOfficerSchema }) body: z.infer<typeof assignFieldOfficerSchema>,
	) {
		return this.groups.assignFieldOfficer(p, body.groupIds, body.fieldOfficerUserId);
	}

	@Get(':id')
	@ApiOkResponse({ standardSchema: groupSchema })
	get(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
		return this.groups.get(p, id);
	}

	@Patch(':id')
	@Roles('admin', 'programme_staff', 'field_officer')
	@ApiOkResponse({ standardSchema: groupSchema })
	update(
		@CurrentPrincipal() p: Principal,
		@Param('id', ParseUUIDPipe) id: string,
		@Body({ schema: updateGroupSchema }) body: z.infer<typeof updateGroupSchema>,
	) {
		return this.groups.update(p, id, body);
	}

	/** Balances straight from the ledger, the books self-check and data freshness (the dashboard shows synced data only). */
	@Get(':id/summary')
	@ApiOkResponse({ standardSchema: groupSummarySchema })
	summary(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
		return this.db.run(p.tenantId, async (tx) => {
			if (!(await this.scope.canAccessGroup(tx, p, id))) throw new ForbiddenException();
			const b = await this.ledger.groupBalances(tx, id);
			const [m] = await tx.select({ n: count() }).from(members).where(eq(members.groupId, id));
			const [last] = await tx
				.select({ at: max(ledgerEntries.receivedAt) })
				.from(ledgerEntries)
				.where(eq(ledgerEntries.groupId, id));
			const [open] = await tx
				.select({ n: count() })
				.from(flags)
				.where(and(eq(flags.groupId, id), eq(flags.status, 'open')));
			return {
				cashInBox: b[ACCOUNTS.cashBox] ?? 0,
				savings: b[ACCOUNTS.memberSavings] ?? 0,
				loansOutstanding: b[ACCOUNTS.loansReceivable] ?? 0,
				socialFund: b[ACCOUNTS.socialFund] ?? 0,
				booksDifference: booksDifference(b),
				members: m?.n ?? 0,
				openFlags: open?.n ?? 0,
				lastSyncedAt: last?.at ? new Date(last.at).toISOString() : null,
			};
		});
	}
}

/** Lookups for group forms and filters. */
@ApiTags('groups')
@ApiBearerAuth()
@Controller('v1')
export class GroupLookupsController {
	constructor(private readonly groups: GroupsService) {}

	/** The tenant's locations, one level at a time (Province → District → Sector → Cell → Village in Rwanda). */
	@Get('admin-areas')
	@ApiOkResponse({ standardSchema: areasSchema })
	areas(@CurrentPrincipal() p: Principal, @Query({ schema: areasQuerySchema }) q: z.infer<typeof areasQuerySchema>) {
		return this.groups.areas(p, q);
	}

	@Get('programmes')
	@ApiOkResponse({ standardSchema: programmesSchema })
	programmes(@CurrentPrincipal() p: Principal) {
		return this.groups.programmes(p);
	}
}
