-- Multi-guild: every guild-owned row gets a guild_id. Existing rows become
-- guild 1 (True North). Row-level security hides other guilds' rows from the
-- tn_app role, which the app switches to for guild work (see withGuild).
CREATE OR REPLACE FUNCTION current_guild_id() RETURNS integer
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.guild_id', true), '')::integer $$;
--> statement-breakpoint
CREATE TABLE "guilds" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"discord_guild_id" varchar(20),
	"timezone" text DEFAULT 'America/Chicago' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"plan" text DEFAULT 'free' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guilds_slug_unique" UNIQUE("slug"),
	CONSTRAINT "guilds_discord_guild_id_unique" UNIQUE("discord_guild_id")
);
--> statement-breakpoint
-- Guild 1 owns all existing data. Its Discord settings are filled from config.yml on the next start.
INSERT INTO "guilds" ("slug", "name", "plan") VALUES ('truenorth', 'True North', 'lifetime');
--> statement-breakpoint
CREATE TABLE "guild_domains" (
	"domain" text PRIMARY KEY NOT NULL,
	"guild_id" integer NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "guild_bots" (
	"guild_id" integer PRIMARY KEY NOT NULL,
	"token_encrypted" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "guild_domains" ADD CONSTRAINT "guild_domains_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "guild_bots" ADD CONSTRAINT "guild_bots_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "attendance" DROP CONSTRAINT "attendance_member_id_members_discord_id_fk";
--> statement-breakpoint
ALTER TABLE "characters" DROP CONSTRAINT "characters_member_id_members_discord_id_fk";
--> statement-breakpoint
ALTER TABLE "dkp_ledger" DROP CONSTRAINT "dkp_ledger_member_id_members_discord_id_fk";
--> statement-breakpoint
ALTER TABLE "import_rows" DROP CONSTRAINT "import_rows_matched_member_id_members_discord_id_fk";
--> statement-breakpoint
ALTER TABLE "item_awards" DROP CONSTRAINT "item_awards_member_id_members_discord_id_fk";
--> statement-breakpoint
ALTER TABLE "role_history" DROP CONSTRAINT "role_history_member_id_members_discord_id_fk";
--> statement-breakpoint
ALTER TABLE "tracking_sessions" DROP CONSTRAINT "tracking_sessions_member_id_members_discord_id_fk";
--> statement-breakpoint
ALTER TABLE "event_categories" DROP CONSTRAINT "event_categories_name_unique";
--> statement-breakpoint
ALTER TABLE "event_templates" DROP CONSTRAINT "event_templates_name_unique";
--> statement-breakpoint
ALTER TABLE "mobs" DROP CONSTRAINT "mobs_name_unique";
--> statement-breakpoint
DROP INDEX "audit_log_created_idx";
--> statement-breakpoint
DROP INDEX "characters_name_lower_uq";
--> statement-breakpoint
DROP INDEX "characters_member_idx";
--> statement-breakpoint
DROP INDEX "classes_name_lower_uq";
--> statement-breakpoint
DROP INDEX "dkp_ledger_member_idx";
--> statement-breakpoint
DROP INDEX "races_name_lower_uq";
--> statement-breakpoint
DROP INDEX "role_history_member_idx";
--> statement-breakpoint
DROP INDEX "skills_name_lower_uq";
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "members" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "role_history" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "role_history" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "role_history" ADD CONSTRAINT "role_history_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "classes" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "classes" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "races" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "races" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "races" ADD CONSTRAINT "races_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "skills" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "characters" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "character_skills" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "character_skills" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "character_skills" ADD CONSTRAINT "character_skills_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "settings" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_rows" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "import_rows" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "event_categories" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "event_categories" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "event_categories" ADD CONSTRAINT "event_categories_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mobs" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "mobs" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "mobs" ADD CONSTRAINT "mobs_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "event_templates" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "event_templates" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "event_templates" ADD CONSTRAINT "event_templates_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "event_series" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "event_series" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "event_series" ADD CONSTRAINT "event_series_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "attendance" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "attendance" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "tracking_sessions" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD CONSTRAINT "tracking_sessions_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_awards" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "item_awards" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "item_awards" ADD CONSTRAINT "item_awards_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD COLUMN "guild_id" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "dkp_ledger" ALTER COLUMN "guild_id" SET DEFAULT current_guild_id();
--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "members" DROP CONSTRAINT "members_pkey";
--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_pkey" PRIMARY KEY("guild_id","discord_id");
--> statement-breakpoint
ALTER TABLE "settings" DROP CONSTRAINT "settings_pkey";
--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_pkey" PRIMARY KEY("guild_id","key");
--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_member_fk" FOREIGN KEY ("guild_id","member_id") REFERENCES "public"."members"("guild_id","discord_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_member_fk" FOREIGN KEY ("guild_id","member_id") REFERENCES "public"."members"("guild_id","discord_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_member_fk" FOREIGN KEY ("guild_id","member_id") REFERENCES "public"."members"("guild_id","discord_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_matched_member_fk" FOREIGN KEY ("guild_id","matched_member_id") REFERENCES "public"."members"("guild_id","discord_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_awards" ADD CONSTRAINT "item_awards_member_fk" FOREIGN KEY ("guild_id","member_id") REFERENCES "public"."members"("guild_id","discord_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "role_history" ADD CONSTRAINT "role_history_member_fk" FOREIGN KEY ("guild_id","member_id") REFERENCES "public"."members"("guild_id","discord_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD CONSTRAINT "tracking_sessions_member_fk" FOREIGN KEY ("guild_id","member_id") REFERENCES "public"."members"("guild_id","discord_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "event_categories_name_uq" ON "event_categories" USING btree ("guild_id","name");
--> statement-breakpoint
CREATE UNIQUE INDEX "event_templates_name_uq" ON "event_templates" USING btree ("guild_id","name");
--> statement-breakpoint
CREATE UNIQUE INDEX "mobs_name_uq" ON "mobs" USING btree ("guild_id","name");
--> statement-breakpoint
CREATE INDEX "audit_log_created_idx" ON "audit_log" USING btree ("guild_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "characters_name_lower_uq" ON "characters" USING btree ("guild_id",lower("name"));
--> statement-breakpoint
CREATE INDEX "characters_member_idx" ON "characters" USING btree ("guild_id","member_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "classes_name_lower_uq" ON "classes" USING btree ("guild_id",lower("name"));
--> statement-breakpoint
CREATE INDEX "dkp_ledger_member_idx" ON "dkp_ledger" USING btree ("guild_id","member_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "races_name_lower_uq" ON "races" USING btree ("guild_id",lower("name"));
--> statement-breakpoint
CREATE INDEX "role_history_member_idx" ON "role_history" USING btree ("guild_id","member_id","role");
--> statement-breakpoint
CREATE UNIQUE INDEX "skills_name_lower_uq" ON "skills" USING btree ("guild_id",lower("name"));
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tn_app') THEN
    CREATE ROLE tn_app NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE "members" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "members" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "role_history" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "role_history" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "classes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "classes" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "races" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "races" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "skills" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "skills" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "characters" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "characters" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "character_skills" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "character_skills" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "audit_log" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "settings" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "import_rows" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "import_rows" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "event_categories" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_categories" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "mobs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "mobs" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "event_templates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_templates" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "event_series" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_series" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "events" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "attendance" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "attendance" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "tracking_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "tracking_sessions" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "item_awards" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "item_awards" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "dkp_ledger" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "dkp_ledger" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
