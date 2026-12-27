CREATE TABLE "hourly_roles" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"name" text NOT NULL,
	"icon" text,
	"per_hour" integer,
	"max_minutes" integer,
	"max_count" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"mob_override" boolean DEFAULT false NOT NULL,
	"requires_mob" boolean DEFAULT false NOT NULL,
	"window_only" boolean DEFAULT false NOT NULL,
	"instructions" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hourly_role_mob_values" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"role_id" integer NOT NULL,
	"mob_id" integer NOT NULL,
	"per_hour" integer,
	"max_minutes" integer,
	"max_count" integer,
	"instructions" text,
	"disabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hourly_role_mob_values_role_id_mob_id_pk" PRIMARY KEY("role_id","mob_id")
);
--> statement-breakpoint
ALTER TABLE "hourly_roles" ADD CONSTRAINT "hourly_roles_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hourly_role_mob_values" ADD CONSTRAINT "hourly_role_mob_values_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hourly_role_mob_values" ADD CONSTRAINT "hourly_role_mob_values_role_id_hourly_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."hourly_roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hourly_role_mob_values" ADD CONSTRAINT "hourly_role_mob_values_mob_id_mobs_id_fk" FOREIGN KEY ("mob_id") REFERENCES "public"."mobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hourly_roles_name_uq" ON "hourly_roles" USING btree ("guild_id",lower("name")) WHERE archived_at is null;--> statement-breakpoint
CREATE INDEX "hourly_role_mob_values_mob_idx" ON "hourly_role_mob_values" USING btree ("mob_id");--> statement-breakpoint
ALTER TABLE "hourly_roles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "hourly_roles" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());--> statement-breakpoint
ALTER TABLE "hourly_role_mob_values" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "hourly_role_mob_values" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());--> statement-breakpoint
-- Tracking becomes an ordinary hourly role built from the same settings any role has:
-- spawn window only, a mob is required, values per mob, a 12 hour limit as before.
INSERT INTO "hourly_roles" ("guild_id", "name", "icon", "max_minutes", "mob_override", "requires_mob", "window_only", "instructions")
	SELECT "id", 'Tracking', '👁️', 720, true, true, true, '**Be in place before you start.** Only start tracking once you''re at {mob}''s spawn point with eyes on it. Tracking time counts from now.

When it spawns:

1. In Discord, type `/pop mob:{mob} batphone:True`. That marks it up, sends the @everyone batphone, and opens the raid channel.
2. Stay on it and post what you see in the raid channel until the raid arrives.
3. When it dies, record it with `/tod mob:{mob}`.' FROM "guilds";--> statement-breakpoint
-- Each mob's tracking value becomes its own rate on the Tracking role.
INSERT INTO "hourly_role_mob_values" ("guild_id", "role_id", "mob_id", "per_hour")
	SELECT m."guild_id", r."id", m."id", m."tracking_per_hour" FROM "mobs" m
	JOIN "hourly_roles" r ON r."guild_id" = m."guild_id" AND r."name" = 'Tracking'
	WHERE m."tracking_per_hour" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "mobs" DROP COLUMN "tracking_per_hour";--> statement-breakpoint
-- Every tracking session so far (open ones too) belongs to the Tracking role.
ALTER TABLE "tracking_sessions" ADD COLUMN "role_id" integer;--> statement-breakpoint
UPDATE "tracking_sessions" s SET "role_id" = r."id" FROM "hourly_roles" r WHERE r."guild_id" = s."guild_id" AND r."name" = 'Tracking';--> statement-breakpoint
ALTER TABLE "tracking_sessions" ALTER COLUMN "role_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD CONSTRAINT "tracking_sessions_role_id_hourly_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."hourly_roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_sessions" ALTER COLUMN "mob_id" DROP NOT NULL;
--> statement-breakpoint
-- An edited DKP Guide still names the old commands and the fixed 12 hour limit.
UPDATE "settings" SET "value" = replace(replace(replace("value"::text, '/track start', '/role start role:Tracking'), '/track stop', '/role stop'), '{trackingHours}', '12 hours')::jsonb
	WHERE "key" LIKE 'dkp_guide%' AND ("value"::text LIKE '%/track st%' OR "value"::text LIKE '%{trackingHours}%');
