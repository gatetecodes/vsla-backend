ALTER TABLE "audit_events" ADD COLUMN "via_platform" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Platform operators create and configure tenants through the API (decisions, 17 Dec 2026). The tenants table has no
-- row-level security (it is the directory); only the platform routes write to it.
GRANT INSERT, UPDATE ON "tenants" TO vsla_app;
