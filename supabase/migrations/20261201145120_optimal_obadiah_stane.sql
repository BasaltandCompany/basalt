DROP INDEX IF EXISTS "idx_quote_signatures_quote";--> statement-breakpoint
ALTER TABLE "docs" ADD COLUMN IF NOT EXISTS "dispatch_token" text;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN IF NOT EXISTS "dispatch_token" text;--> statement-breakpoint
-- Backfill: prod accumulated duplicate stale 'running' cycle rows while the
-- unique index below was missing (Sep-Oct zombies, attempts=0, untouched).
-- Close any running cycle untouched for 24h so the index can be created;
-- fresh replays have no running rows and this is a no-op.
UPDATE "brain_jobs" SET status = 'failed', error = 'stale cycle closed by migration 20261201145120' WHERE phase = 'cycle' AND status = 'running' AND updated_at < now() - interval '24 hours';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "brain_jobs_one_running_cycle" ON "brain_jobs" USING btree ("phase") WHERE phase = 'cycle' and status = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "quote_signatures_quote_member_key" ON "quote_signatures" USING btree ("quote_id","member_id");