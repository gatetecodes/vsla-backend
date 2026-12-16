-- Local development only: the app logs in as vsla_api, a member of vsla_app, so row-level security applies.
-- Migration 0001 grants vsla_app its privileges. Production roles are created by the infra runbook.
CREATE ROLE vsla_app NOLOGIN;
CREATE ROLE vsla_api LOGIN PASSWORD 'vsla' IN ROLE vsla_app;
