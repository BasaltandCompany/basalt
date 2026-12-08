CREATE TABLE IF NOT EXISTS "project_proofs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"baseline" text DEFAULT '' NOT NULL,
	"result" text DEFAULT '' NOT NULL,
	"period" text DEFAULT '' NOT NULL,
	"evidence" text DEFAULT '' NOT NULL,
	"public_draft" text DEFAULT '' NOT NULL,
	"follow_up_on" date,
	"requested_at" timestamp with time zone,
	"feedback" text DEFAULT '' NOT NULL,
	"testimonial" text DEFAULT '' NOT NULL,
	"reviewer_id" uuid,
	"reviewer_name" text DEFAULT '' NOT NULL,
	"reviewed_draft" text,
	"responded_at" timestamp with time zone,
	"publication_scope" text DEFAULT 'private' NOT NULL,
	"approved_draft" text,
	"approved_company_id" uuid,
	"approved_company_name" text DEFAULT '' NOT NULL,
	"approved_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_proofs_project_id_unique" UNIQUE("project_id"),
	CONSTRAINT "proof_publication_scope" CHECK ("project_proofs"."publication_scope" in ('private', 'anonymous', 'named'))
);
--> statement-breakpoint
ALTER TABLE "project_proofs" ADD CONSTRAINT "project_proofs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_proofs" ADD CONSTRAINT "project_proofs_reviewer_id_client_members_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."client_members"("id") ON DELETE set null ON UPDATE no action;