CREATE TABLE IF NOT EXISTS "fix_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"finding_id" uuid,
	"review_id" uuid,
	"installation_id" bigint NOT NULL,
	"repo" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"sandbox_task_id" text,
	"pr_url" text,
	"pr_number" integer,
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "security_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"week_of" date NOT NULL,
	"tool" text NOT NULL,
	"severity" text DEFAULT 'medium' NOT NULL,
	"fingerprint" text NOT NULL,
	"title" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"fix_text" text DEFAULT '' NOT NULL,
	"where" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"kev" boolean DEFAULT false NOT NULL,
	"pr_url" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "reviewer_reviews" ADD COLUMN IF NOT EXISTS "body" text;--> statement-breakpoint
ALTER TABLE "fix_requests" ADD CONSTRAINT "fix_requests_finding_id_security_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."security_findings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fix_requests" ADD CONSTRAINT "fix_requests_review_id_reviewer_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviewer_reviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_findings" ADD CONSTRAINT "security_findings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_fix_requests_finding" ON "fix_requests" USING btree ("finding_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_fix_requests_review" ON "fix_requests" USING btree ("review_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_security_findings_company_fp" ON "security_findings" USING btree ("company_id","fingerprint");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_security_findings_company" ON "security_findings" USING btree ("company_id","status");