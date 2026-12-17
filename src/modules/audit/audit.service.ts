import { Injectable } from '@nestjs/common';
import { desc, eq, sql } from 'drizzle-orm';
import { chainHash } from '../../common/hash.js';
import { newId } from '../../common/ids.js';
import { currentPrincipal } from '../../common/request-context.js';
import type { Tx } from '../../database/database.module.js';
import { auditEvents } from '../../database/schema/index.js';

export interface AuditInput {
	tenantId: string;
	actorUserId?: string | undefined;
	action: string;
	entity: string;
	entityId?: string | undefined;
	before?: unknown;
	after?: unknown;
	/** A platform operator's action. Read from the request when left out. */
	viaPlatform?: boolean;
}

/** Append-only, hash-chained per tenant: logins, personal-data views, exports, configuration changes, corrections. */
@Injectable()
export class AuditService {
	async record(tx: Tx, input: AuditInput): Promise<void> {
		// Serialise writers per tenant so two requests never chain onto the same previous hash.
		await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`audit:${input.tenantId}`}))`);
		const [last] = await tx
			.select({ hash: auditEvents.hash })
			.from(auditEvents)
			.where(eq(auditEvents.tenantId, input.tenantId))
			.orderBy(desc(auditEvents.seq))
			.limit(1);
		const beforeHash = input.before === undefined ? null : chainHash(null, input.before);
		const afterHash = input.after === undefined ? null : chainHash(null, input.after);
		const id = newId();
		const prevHash = last?.hash ?? null;
		const hash = chainHash(prevHash, { id, action: input.action, entity: input.entity, entityId: input.entityId, beforeHash, afterHash });
		await tx.insert(auditEvents).values({
			id,
			tenantId: input.tenantId,
			actorUserId: input.actorUserId,
			viaPlatform: input.viaPlatform ?? currentPrincipal()?.platformTenantId !== undefined,
			action: input.action,
			entity: input.entity,
			entityId: input.entityId,
			beforeHash,
			afterHash,
			prevHash,
			hash,
		});
	}
}
