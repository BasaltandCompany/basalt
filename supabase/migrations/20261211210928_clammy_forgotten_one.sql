ALTER TABLE "issues" ADD COLUMN IF NOT EXISTS "parent_issue_id" uuid;--> statement-breakpoint
-- ISS-187 review: ADD CONSTRAINT has no IF NOT EXISTS — guard it manually so a
-- replay (or drift-healed db with the same FK under this name) doesn't fail.
-- Keep in sync with drizzle's generated constraint name above.
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'issues_parent_issue_id_issues_id_fk') THEN
		ALTER TABLE "issues" ADD CONSTRAINT "issues_parent_issue_id_issues_id_fk" FOREIGN KEY ("parent_issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_issues_parent" ON "issues" USING btree ("parent_issue_id");