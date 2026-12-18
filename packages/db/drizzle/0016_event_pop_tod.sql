ALTER TABLE "events" ADD COLUMN "batphone" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "tod_note_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "tod_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "tod_by" varchar(20);--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "tod_source" text;