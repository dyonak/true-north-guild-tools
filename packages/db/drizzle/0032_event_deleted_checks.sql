ALTER TABLE "event_ticks" ADD COLUMN "taken_off" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "deleted_checks" jsonb DEFAULT '[]'::jsonb NOT NULL;