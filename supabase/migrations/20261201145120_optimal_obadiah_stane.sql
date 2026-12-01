DROP INDEX "idx_quote_signatures_quote";--> statement-breakpoint
ALTER TABLE "docs" ADD COLUMN IF NOT EXISTS "dispatch_token" text;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN IF NOT EXISTS "dispatch_token" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "brain_jobs_one_running_cycle" ON "brain_jobs" USING btree ("phase") WHERE phase = 'cycle' and status = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "quote_signatures_quote_member_key" ON "quote_signatures" USING btree ("quote_id","member_id");