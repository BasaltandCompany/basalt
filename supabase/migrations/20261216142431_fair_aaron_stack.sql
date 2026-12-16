CREATE TABLE IF NOT EXISTS "short_ids" (
	"short_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "short_ids_kind_entity_uq" ON "short_ids" USING btree ("kind","entity_id");