CREATE TABLE "history_scans" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"channel_id" varchar(20) NOT NULL,
	"channel_name" text,
	"until_at" timestamp with time zone NOT NULL,
	"before_id" varchar(20),
	"messages_read" integer DEFAULT 0 NOT NULL,
	"links_queued" integer DEFAULT 0 NOT NULL,
	"done_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "history_scans_guild_id_channel_id_pk" PRIMARY KEY("guild_id","channel_id")
);
--> statement-breakpoint
CREATE TABLE "mob_items" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"mob_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mob_items_mob_id_item_id_pk" PRIMARY KEY("mob_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "wiki_scrapes" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"kind" text NOT NULL,
	"url" text NOT NULL,
	"mob_id" integer,
	"requested_by" varchar(20),
	"requested_by_name" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	"result" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "zones" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"wiki_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zones_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "kind" text DEFAULT 'raid' NOT NULL;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "zone_id" integer;--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "zone_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "history_scans" ADD CONSTRAINT "history_scans_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mob_items" ADD CONSTRAINT "mob_items_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mob_items" ADD CONSTRAINT "mob_items_mob_id_mobs_id_fk" FOREIGN KEY ("mob_id") REFERENCES "public"."mobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mob_items" ADD CONSTRAINT "mob_items_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_scrapes" ADD CONSTRAINT "wiki_scrapes_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_scrapes" ADD CONSTRAINT "wiki_scrapes_mob_id_mobs_id_fk" FOREIGN KEY ("mob_id") REFERENCES "public"."mobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mob_items_item_idx" ON "mob_items" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wiki_scrapes_uq" ON "wiki_scrapes" USING btree ("guild_id","kind","url");--> statement-breakpoint
CREATE INDEX "wiki_scrapes_due_idx" ON "wiki_scrapes" USING btree ("done_at","next_attempt_at");--> statement-breakpoint
ALTER TABLE "mobs" ADD CONSTRAINT "mobs_zone_id_zones_id_fk" FOREIGN KEY ("zone_id") REFERENCES "public"."zones"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mob_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "mob_items" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "wiki_scrapes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "wiki_scrapes" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "history_scans" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "history_scans" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
-- Every mob so far was added by officers: they are raid mobs (the column default). Link their wiki loot to the item list.
INSERT INTO "mob_items" ("guild_id", "mob_id", "item_id")
SELECT DISTINCT m."guild_id", m."id", i."id"
FROM "mobs" m
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m."loot") = 'array' THEN m."loot" ELSE '[]'::jsonb END) AS l
JOIN "items" i ON i."name" = l->>'name'
ON CONFLICT DO NOTHING;
