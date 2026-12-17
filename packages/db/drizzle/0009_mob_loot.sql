ALTER TABLE "mobs" ALTER COLUMN "respawn_minutes" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "mob_id" integer;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "wiki_url" text;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "loot" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "loot_fetched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "loot_error" text;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_mob_id_mobs_id_fk" FOREIGN KEY ("mob_id") REFERENCES "public"."mobs"("id") ON DELETE no action ON UPDATE no action;