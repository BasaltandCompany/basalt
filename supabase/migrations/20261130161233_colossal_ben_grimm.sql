-- Enum has no IF NOT EXISTS in Postgres; prod snapshot drift already created
-- user_kind, so replay must tolerate it (same guard style as 20260908213612).
DO $$ BEGIN
	CREATE TYPE "public"."user_kind" AS ENUM('human', 'agent');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" "user_kind" DEFAULT 'human' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "users_name_unique" UNIQUE("name")
);

-- Seed the identity data the assignee picker assumes (idempotent replay).
INSERT INTO "users" ("name", "kind") VALUES ('collin', 'human'), ('agent:pi', 'agent') ON CONFLICT ("name") DO NOTHING;
