CREATE TYPE "public"."issue_event_type" AS ENUM('created', 'status', 'priority', 'assignee', 'linked_pr');--> statement-breakpoint
ALTER TYPE "public"."issue_status" ADD VALUE 'blocked' BEFORE 'done';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "issue_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issue_id" uuid NOT NULL,
	"actor" text,
	"type" "issue_event_type" NOT NULL,
	"from_value" text,
	"to_value" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN IF NOT EXISTS "created_by" text;--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'issue_events_issue_id_issues_id_fk') THEN
		ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_issue_events_issue" ON "issue_events" USING btree ("issue_id");