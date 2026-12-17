CREATE TABLE "event_images" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"content_type" text NOT NULL,
	"data" text NOT NULL,
	"created_by" varchar(20),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "image_id" integer;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "discord_event_id" varchar(20);--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "discord_event_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "discord_event_status" integer;--> statement-breakpoint
ALTER TABLE "event_images" ADD CONSTRAINT "event_images_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_image_id_event_images_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."event_images"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_images" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_images" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
