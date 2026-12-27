ALTER TABLE "items" ADD COLUMN "icon_wanted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "icon_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wiki_scrapes" ADD COLUMN "channel_id" varchar(20);--> statement-breakpoint
ALTER TABLE "wiki_scrapes" ADD COLUMN "message_id" varchar(20);