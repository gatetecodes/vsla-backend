# vsla-api

API and background workers for the VSLA platform: offline sync, the append-only ledger, multi-tenancy with row-level security, and the member SMS foundation (switched off). NestJS 12 on PostgreSQL and Redis; calculations from `@vsla/rules`.

## Run it locally

Clone `vsla-rules` beside this repo and build it first (`pnpm install && pnpm build` there).

```sh
cp .env.example .env            # then set JWT_SECRET and PII_KEY
docker compose up -d            # PostgreSQL 17 and Redis 7
pnpm install
pnpm dev:setup                  # schema, demo tenant RDI, logins; prints how to sign in
pnpm start:dev                  # http://localhost:3000/docs
pnpm worker:dev                 # notifications queue (second terminal)
```

`pnpm dev:setup` leaves you ready to try everything (development only; it refuses production and any database that is not on this machine). Run it again whenever you pull new migrations.

| To try | Sign in with |
| --- | --- |
| Portal (`vsla-web`, organisation code `RDI`) | `admin@rdi.test`, `programme@rdi.test` or `officer@rdi.test`, password `rdi-demo-password`, then the authenticator code `pnpm dev:login` prints (or add the printed secret to an authenticator app once) |
| Platform console (organisation code `PLATFORM`) | `operator@platform.test`, same password and authenticator: tenants, their settings, and Open as administrator |
| App, first sign-in | `+250` `788 000 001` (Mukamana Jeanne, champion of Twisungane) or `788 000 002` (Mugisha Patrick, field officer), with the phone code `pnpm dev:login` prints. Codes work once, for 30 minutes |

The demo tenant also has Rwanda's locations and seven groups across Gisagara, Huye and Nyanza in every status, for the portal's Groups pages.

`pnpm dev:login` prints all of this again with fresh codes. `pnpm dev:reset` drops the local database and starts again.

Sign in for real: make yourself a platform operator, then create tenants from the portal's platform console (or with `tenant:create`). Each prints a setup code for the portal's setup page (password, then an authenticator app):

```sh
pnpm platform:operator --email you@example.com --name "Your Name"   # a platform operator, organisation code PLATFORM (again: a new setup code)
pnpm tenant:create --code ACME --name "Acme Savings" --admin-name "Jane Admin" --admin-email jane@acme.test
pnpm admin:code --tenant ACME --email jane@acme.test   # a new setup code (lost password or authenticator)
pnpm tenant:branding --tenant ACME --logo-on-dark dark.svg --logo-on-light light.svg   # logos (SVG/PNG, under 48 KB)
pnpm tenant:branding --tenant ACME --dashboard-title "Programme overview"   # the portal dashboard's title (default "Dashboard")
pnpm phone:code --tenant ACME --phone 0788123456 --name "Uwase Diane"   # a phone code for the app (creates a champion if new)
pnpm areas:load --tenant ACME   # the country's locations (tenant:create does this when data/admin-areas/<country>.json exists)
```

Logos are stored inline in the tenant's settings, so the app shows them offline. RDI's are in `../vsla-infra/tenants/rdi/`.

Or get a development token (only when `ENABLE_DEV_AUTH=true`, refused in production):

```sh
curl -s localhost:3000/v1/auth/dev-token -H 'content-type: application/json' \
  -d '{"tenantCode":"RDI","userId":"0193a000-0000-7000-8000-000000000020"}'
```

## What is here

| Area | Where | Status |
| --- | --- | --- |
| Schema: tenants, groups, members (personal fields encrypted apart), cycles, versioned constitutions, meetings, attendance, ledger, loans, installments, consent, users, devices, audit, change log, flags, notifications | `src/database/schema`, `drizzle/` | Done |
| Row-level security on every tenant table, append-only grants on ledger, audit and receipts | `drizzle/0001_rls.sql` | Done, tested |
| Sync: `POST /v1/sync/push` (idempotent, per-record accepted / duplicate / flagged / rejected), `GET /v1/sync/pull` (cursor) | `src/modules/sync` | Done, tested |
| Ledger: double-entry postings from the rules package, per-group hash chain, server re-check of device figures | `src/modules/ledger` | Done, tested |
| Flags: duplicate meeting, cash difference, over-limit loan, rules mismatch, clock skew | `src/modules/sync` | Done |
| Member SMS: outbox, templates, `SmsPort` with a dry-run adapter, `sms` flag per tenant and group, BullMQ worker | `src/modules/notifications` | Foundation done; provider adapter when funded |
| File storage through your `upload-r2-assets` Worker (non-personal files only) | `src/modules/storage` | Done |
| Hash-chained audit log | `src/modules/audit` | Done: sign-ins (and failures), password and TOTP set-up, users created, codes issued, devices activated and revoked |
| Identity: phone activation with staff codes and an Ed25519 device key; 15-minute app tokens minted only from assertions signed with that key; device revocation effective on the next request; portal sign-in with password and TOTP (RFC 6238); users and devices with per-role management rules; `tenant:create`, `admin:code`, `tenant:branding` and `phone:code` commands | `src/modules/identity`, `src/common/auth` | Done, tested (13 e2e) |
| Groups: paged list with filters (name or code, status, any level of place, field officer, programme), read a group, hand groups to a field officer (one or many; groups themselves are created in the app, FG §5.1); location and programme lookups; phones in one stored form (`src/common/phone.ts`, mobile numbers only, read in the tenant's country) | `src/modules/groups`, `src/database/admin-areas.ts`, `data/admin-areas` | Done, tested (11 e2e) |
| Auth: JWT guard, roles, group scope | `src/common/auth` | Done |
| Who does what: a permission catalogue with the roles that may ever hold each (`common/auth/permissions.ts`), platform limits per tenant (`/v1/platform/tenants/{id}/permissions`), administrators' grants (`/v1/permissions`), FG §3 by default; the money and privacy guardrails are not permissions | `src/modules/permissions` | Done, tested |
| Platform console: list, create and configure tenants, open one as its administrator (audit marked as platform) | `src/modules/platform` | Done, tested |
| Loans approval, cycles and share-out, corrections (maker-checker), reporting schema, statements (PDF + QR), integrations | — | Next, in the weeks 6–9 build |

## Tests

```sh
pnpm test        # unit
TEST_OWNER_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test:e2e
```

It uses `REDIS_URL` (default `redis://localhost:6379`). If your local Redis has a password, pass the same `REDIS_URL` as in `.env`; otherwise queuing SMS receipts fails and the meeting-close test sees `rejected` instead of `flagged`.

The e2e suite creates its own database, runs the migrations, and checks sync end to end, cross-tenant isolation, row-level security with no tenant set, and that the app role cannot update a ledger entry.

## Deploy (Coolify)

One image, three commands: `node dist/main.js` (API), `node dist/worker.js` (worker), `node dist/database/migrate.js` (deploy step: migrations with `MIGRATION_DATABASE_URL`, the `vsla_api` role with `APP_DB_PASSWORD`, demo data with `SEED_DEMO=true` outside production). Health checks: `/health/live` and `/health`. CI pushes the image to GHCR; `vsla-infra/coolify` runs it as a Coolify stack.

`openapi.json` is the contract for `vsla-mobile` and `vsla-web`; they generate typed clients from it.
