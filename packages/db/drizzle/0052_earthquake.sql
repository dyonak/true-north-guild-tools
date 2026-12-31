ALTER TABLE "events" ADD COLUMN "earthquake" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "quake_up" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "quake_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "quake_killed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "prev_death_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "batphone_at" timestamp with time zone;