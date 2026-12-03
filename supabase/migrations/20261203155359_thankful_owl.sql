CREATE TABLE IF NOT EXISTS "agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" text NOT NULL,
	"run_id" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"elapsed_ms" integer NOT NULL,
	"title" text NOT NULL,
	"workspace" text,
	"usage" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_elapsed_check" CHECK ("agent_runs"."elapsed_ms" >= 0),
	CONSTRAINT "agent_run_span_check" CHECK ("agent_runs"."ended_at" >= "agent_runs"."started_at"),
	CONSTRAINT "agent_run_status_check" CHECK ("agent_runs"."status" in ('proposed', 'confirmed', 'dismissed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_runs_session_run" ON "agent_runs" USING btree ("session_id","run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_agent_runs_ended" ON "agent_runs" USING btree ("ended_at");