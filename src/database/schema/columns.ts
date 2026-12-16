import { sql } from 'drizzle-orm';
import { bigint, customType, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Every tenant-owned row carries tenant_id; row-level security (migration 0001) filters on it. */
export const tenantId = () => uuid('tenant_id').notNull();

/** Ids are UUIDv7, generated on the device for anything recorded offline, so they sort by time and never clash. */
export const id = () => uuid('id').primaryKey();

/** Whole RWF (or the tenant's currency unit). Never numeric/float. */
export const amount = (name: string) => bigint(name, { mode: 'number' });

export const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().default(sql`now()`);

/** Encrypted personal fields (PiiService): iv + tag + ciphertext. */
export const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
