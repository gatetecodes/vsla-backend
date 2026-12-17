CREATE INDEX "groups_area_idx" ON "groups" USING btree ("admin_area_id");--> statement-breakpoint
CREATE INDEX "admin_areas_parent_idx" ON "admin_areas" USING btree ("parent_id");