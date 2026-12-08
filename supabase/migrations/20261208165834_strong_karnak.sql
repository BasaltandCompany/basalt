CREATE TABLE IF NOT EXISTS "reviewer_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" bigint NOT NULL,
	"repo" text NOT NULL,
	"pr_number" integer,
	"pr_github_id" bigint,
	"finding_key" text NOT NULL,
	"title" text NOT NULL,
	"severity" text DEFAULT 'medium' NOT NULL,
	"cwe" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"trace_md" text DEFAULT '' NOT NULL,
	"poc_md" text DEFAULT '' NOT NULL,
	"evidence_md" text DEFAULT '' NOT NULL,
	"suggestion_md" text,
	"fix_ref" text,
	"static_only" boolean DEFAULT false NOT NULL,
	"introduced_by_pr" boolean DEFAULT true NOT NULL,
	"last_checked_sha" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fix_requests" ADD COLUMN IF NOT EXISTS "reviewer_finding_id" uuid;--> statement-breakpoint
ALTER TABLE "reviewer_installations" ADD COLUMN IF NOT EXISTS "audits" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reviewer_reviews" ADD COLUMN IF NOT EXISTS "kind" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "reviewer_findings_uq" ON "reviewer_findings" USING btree ("repo","finding_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_reviewer_findings_installation" ON "reviewer_findings" USING btree ("installation_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_reviewer_findings_repo_pr" ON "reviewer_findings" USING btree ("repo","pr_number");--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fix_requests_reviewer_finding_id_reviewer_findings_id_fk') THEN
		ALTER TABLE "fix_requests" ADD CONSTRAINT "fix_requests_reviewer_finding_id_reviewer_findings_id_fk" FOREIGN KEY ("reviewer_finding_id") REFERENCES "public"."reviewer_findings"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_fix_requests_reviewer_finding" ON "fix_requests" USING btree ("reviewer_finding_id");