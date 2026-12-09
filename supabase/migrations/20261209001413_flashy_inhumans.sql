CREATE TABLE IF NOT EXISTS "webhook_claims" (
	"key" text PRIMARY KEY NOT NULL,
	"claimed_at" timestamp DEFAULT now() NOT NULL
);
