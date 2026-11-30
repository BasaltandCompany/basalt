CREATE TYPE "public"."user_kind" AS ENUM('human', 'agent');--> statement-breakpoint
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
