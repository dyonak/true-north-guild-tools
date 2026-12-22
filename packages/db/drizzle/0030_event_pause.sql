ALTER TABLE "events" ADD COLUMN "checks_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "checks_paused_ms" integer DEFAULT 0 NOT NULL;