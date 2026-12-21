ALTER TABLE "members" ADD COLUMN "welcome_state" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "welcome_queued_at" timestamp with time zone;