CREATE TABLE IF NOT EXISTS "prospect_touches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"prospect_id" uuid NOT NULL,
	"step" integer NOT NULL,
	"channel" text NOT NULL,
	"subject" text,
	"note" text,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "saved_searches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"interval_days" integer DEFAULT 7 NOT NULL,
	"max_pages" integer DEFAULT 4 NOT NULL,
	"next_page" integer DEFAULT 1 NOT NULL,
	"last_run_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"last_result" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_searches_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "outreach_prospects" ADD COLUMN IF NOT EXISTS "phone" text;--> statement-breakpoint
ALTER TABLE "outreach_prospects" ADD COLUMN IF NOT EXISTS "linkedin_url" text;--> statement-breakpoint
ALTER TABLE "outreach_prospects" ADD COLUMN IF NOT EXISTS "prospeo_person_id" text;--> statement-breakpoint
ALTER TABLE "outreach_prospects" ADD COLUMN IF NOT EXISTS "title" text;--> statement-breakpoint
ALTER TABLE "outreach_prospects" ADD COLUMN IF NOT EXISTS "email_revealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outreach_prospects" ADD COLUMN IF NOT EXISTS "phone_revealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prospect_touches" ADD CONSTRAINT "prospect_touches_prospect_id_outreach_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "public"."outreach_prospects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_touches_prospect" ON "prospect_touches" USING btree ("prospect_id","completed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_prospects_prospeo_person" ON "outreach_prospects" USING btree ("prospeo_person_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_prospects_linkedin" ON "outreach_prospects" USING btree ("linkedin_url");