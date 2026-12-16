# AGENTS.md — vsla-api

NestJS 12 modular monolith for the VSLA platform (RDI is the first tenant). Read the system design doc before changing money, sync or tenancy code.

## Ground rules

- **Money is append-only.** Only `LedgerService.append` writes `ledger_entries`. Never update or delete an entry; a correction is a reversal (`reversesId`) plus a new entry. The database role has no UPDATE or DELETE on that table.
- **Every query runs inside `TenantDb.run(tenantId, tx => …)`.** It sets `app.tenant_id`; row-level security filters every tenant table. Inside a tenant, narrow by group with `ScopeService`.
- **Calculations come from `@vsla/rules`.** Never re-implement a formula here; the app and the server must agree to the RWF.
- **Amounts are integers** (whole RWF). Rates are basis points.
- **Nothing personal leaves Rwanda.** R2 (via the Worker) takes `audio`, `assets` and `branding` only. No third-party telemetry: observability is self-hosted (OpenTelemetry, Grafana, GlitchTip).
- **Sync records are immutable facts** with device-generated UUIDv7 ids. A state change (e.g. closing a meeting) is a new record, never a resend of an old id.
- **Member SMS stays off** until RDI funds it: the `sms` feature flag plus a provider adapter behind `SmsPort`. Don't send from anywhere else.

## Conventions

- ESM: relative imports end in `.js`; use `import.meta.dirname`, not `__dirname`.
- Validation: Zod schemas passed to `@Body({ schema })` / `@Query({ schema })`; responses documented with `@ApiOkResponse({ standardSchema })`. `openapi.json` is committed and CI fails if it drifts: run `pnpm openapi` after changing a route.
- Biome for lint and format (tabs, single quotes, width 140). Vitest: unit specs beside the code, e2e in `test/` against real PostgreSQL and Redis.
- Schema changes: edit `src/database/schema`, run `pnpm db:generate`, commit the SQL. Hand-written SQL (RLS, grants, partial indexes) goes in a custom migration; every new tenant table needs the same RLS block as migration 0001.
