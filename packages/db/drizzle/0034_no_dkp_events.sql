ALTER TABLE "event_templates" ADD COLUMN "awards_dkp" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "event_templates" ADD COLUMN "create_level" text DEFAULT 'officer' NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "awards_dkp" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "raid_conflict" jsonb;