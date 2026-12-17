-- One home per link (decisions, 17 Dec 2026): a group's field officer is groups.field_officer_user_id only, and
-- user_groups holds the one group each champion runs. Row-level security is forced, so this runs tenant by tenant.
DO $$
DECLARE t uuid;
BEGIN
	FOR t IN SELECT id FROM tenants LOOP
		PERFORM set_config('app.tenant_id', t::text, true);
		-- A field officer linked only from the user form becomes the group's field officer where it has none.
		UPDATE groups g SET field_officer_user_id = x.user_id
		FROM (
			SELECT DISTINCT ON (ug.group_id) ug.group_id, ug.user_id
			FROM user_groups ug JOIN users u ON u.id = ug.user_id
			WHERE u.role = 'field_officer'
			ORDER BY ug.group_id, ug.user_id
		) x
		WHERE g.id = x.group_id AND g.field_officer_user_id IS NULL;
		DELETE FROM user_groups ug USING users u WHERE u.id = ug.user_id AND u.role <> 'champion';
		-- A champion keeps one group (the first by id) before the one-group rule goes on.
		DELETE FROM user_groups a USING user_groups b WHERE a.user_id = b.user_id AND a.group_id > b.group_id;
	END LOOP;
END $$;--> statement-breakpoint
CREATE INDEX "groups_field_officer_idx" ON "groups" USING btree ("field_officer_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_groups_one_group_uq" ON "user_groups" USING btree ("user_id");
