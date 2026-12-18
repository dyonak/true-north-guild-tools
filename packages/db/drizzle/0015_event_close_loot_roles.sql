CREATE TABLE "event_loot" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"event_id" integer NOT NULL,
	"item_id" integer,
	"name" text NOT NULL,
	"url" text,
	"character_id" integer,
	"character_name" text,
	"member_id" varchar(20),
	"added_by" varchar(20),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "class_groups_name_lower_uq";--> statement-breakpoint
ALTER TABLE "class_groups" ADD COLUMN "event_id" integer;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "reminder_minutes" integer;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "close_warned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "close_notice_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "no_show_pinged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "event_loot" ADD CONSTRAINT "event_loot_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_loot" ADD CONSTRAINT "event_loot_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_loot" ADD CONSTRAINT "event_loot_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_loot" ADD CONSTRAINT "event_loot_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_groups" ADD CONSTRAINT "class_groups_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "class_groups_event_name_uq" ON "class_groups" USING btree ("event_id",lower("name")) WHERE "class_groups"."event_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "class_groups_name_lower_uq" ON "class_groups" USING btree ("guild_id",lower("name")) WHERE "class_groups"."event_id" is null;
--> statement-breakpoint
ALTER TABLE "event_loot" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_loot" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());

--> statement-breakpoint
UPDATE "events" SET "close_notice_at" = now(), "close_warned_at" = now(), "no_show_pinged_at" = now() WHERE "status"::text IN ('closed', 'archived', 'awaiting_payout', 'paid');
