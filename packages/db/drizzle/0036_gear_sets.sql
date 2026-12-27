CREATE TABLE "gear_set_items" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"gear_set_id" integer NOT NULL,
	"slot" text NOT NULL,
	"item_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gear_set_items_gear_set_id_slot_pk" PRIMARY KEY("gear_set_id","slot")
);
--> statement-breakpoint
CREATE TABLE "gear_sets" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"character_id" integer NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "item_icons" (
	"icon_id" text PRIMARY KEY NOT NULL,
	"content_type" text,
	"data" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fetched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "icon_id" text;--> statement-breakpoint
ALTER TABLE "gear_set_items" ADD CONSTRAINT "gear_set_items_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gear_set_items" ADD CONSTRAINT "gear_set_items_gear_set_id_gear_sets_id_fk" FOREIGN KEY ("gear_set_id") REFERENCES "public"."gear_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gear_set_items" ADD CONSTRAINT "gear_set_items_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gear_sets" ADD CONSTRAINT "gear_sets_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gear_sets" ADD CONSTRAINT "gear_sets_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gear_set_items_item_idx" ON "gear_set_items" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gear_sets_name_uq" ON "gear_sets" USING btree ("character_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "gear_sets_default_uq" ON "gear_sets" USING btree ("character_id") WHERE "gear_sets"."is_default";--> statement-breakpoint
ALTER TABLE "gear_sets" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "gear_sets" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "gear_set_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "gear_set_items" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
