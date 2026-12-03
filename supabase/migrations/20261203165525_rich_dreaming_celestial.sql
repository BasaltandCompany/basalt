CREATE TABLE IF NOT EXISTS "sequence_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sequence_templates_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "outreach_prospects" ADD COLUMN IF NOT EXISTS "sequence_template_id" uuid;--> statement-breakpoint
ALTER TABLE "outreach_prospects" ADD COLUMN IF NOT EXISTS "sequence_step" integer;--> statement-breakpoint
ALTER TABLE "outreach_prospects" ADD CONSTRAINT "outreach_prospects_sequence_template_id_sequence_templates_id_fk" FOREIGN KEY ("sequence_template_id") REFERENCES "public"."sequence_templates"("id") ON DELETE set null ON UPDATE no action;