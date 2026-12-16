import { Controller, ForbiddenException, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { ACCOUNTS, booksDifference } from '@vsla/rules';
import { and, count, eq, inArray, max } from 'drizzle-orm';
import { CurrentPrincipal } from '../../common/auth/decorators.js';
import type { Principal } from '../../common/auth/principal.js';
import { ScopeService } from '../../common/auth/scope.service.js';
import { TenantDb } from '../../database/database.module.js';
import { flags, groups, ledgerEntries, members } from '../../database/schema/index.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { groupListSchema, groupSummarySchema } from './groups.schemas.js';

@ApiTags('groups')
@ApiBearerAuth()
@Controller('v1/groups')
export class GroupsController {
	constructor(
		private readonly db: TenantDb,
		private readonly scope: ScopeService,
		private readonly ledger: LedgerService,
	) {}

	@Get()
	@ApiOkResponse({ standardSchema: groupListSchema })
	list(@CurrentPrincipal() p: Principal) {
		return this.db.run(p.tenantId, async (tx) => {
			const ids = await this.scope.groupIds(tx, p);
			if (!ids.length) return [];
			return tx
				.select({ id: groups.id, code: groups.code, name: groups.name, status: groups.status })
				.from(groups)
				.where(inArray(groups.id, ids));
		});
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
