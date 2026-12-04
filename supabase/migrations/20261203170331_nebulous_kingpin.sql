ALTER TABLE "time_entries" ADD COLUMN IF NOT EXISTS "quote_item_id" uuid;--> statement-breakpoint
-- ADD CONSTRAINT has no IF NOT EXISTS — guard so replay on a DB that already
-- has the FK (e.g. restored from a snapshot) doesn't abort the migration.
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'time_entries_quote_item_id_quote_line_items_id_fk') THEN
		ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_quote_item_id_quote_line_items_id_fk" FOREIGN KEY ("quote_item_id") REFERENCES "public"."quote_line_items"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_time_entries_quote_item" ON "time_entries" USING btree ("quote_item_id");
