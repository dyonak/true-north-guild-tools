CREATE TYPE "public"."app_role" AS ENUM('applicant', 'member', 'recruiter', 'officer');--> statement-breakpoint
CREATE TYPE "public"."attendance_source" AS ENUM('voice_snapshot', 'self_join', 'officer_add');--> statement-breakpoint
CREATE TYPE "public"."audit_source" AS ENUM('discord', 'web', 'system');--> statement-breakpoint
CREATE TYPE "public"."backup_kind" AS ENUM('scheduled', 'manual', 'pre_restore', 'uploaded');--> statement-breakpoint
CREATE TYPE "public"."event_outcome" AS ENUM('kill', 'no_kill', 'na');--> statement-breakpoint
CREATE TYPE "public"."event_status" AS ENUM('scheduled', 'live', 'awaiting_payout', 'paid', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."import_row_status" AS ENUM('pending', 'unmatched', 'imported', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('queued', 'running', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."job_type" AS ENUM('backup', 'restore');--> statement-breakpoint
CREATE TYPE "public"."ledger_reason" AS ENUM('event_on_time', 'event_hourly', 'event_flat', 'event_bonus', 'tracking', 'bonus', 'item_purchase', 'fine', 'reversal');--> statement-breakpoint
CREATE TYPE "public"."member_status" AS ENUM('active', 'departed');--> statement-breakpoint
CREATE TYPE "public"."payout_mode" AS ENUM('flat', 'hourly', 'incremental');--> statement-breakpoint
CREATE TYPE "public"."role_change_source" AS ENUM('login', 'live', 'daily_sync', 'import', 'officer');--> statement-breakpoint
CREATE TYPE "public"."skill_category" AS ENUM('crafting', 'gathering', 'refining', 'utility');--> statement-breakpoint
CREATE TABLE "attendance" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"member_id" varchar(20) NOT NULL,
	"source" "attendance_source" NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"left_at" timestamp with time zone,
	"added_by" varchar(20)
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"actor_id" varchar(20),
	"actor_name" text NOT NULL,
	"action" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"summary" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"source" "audit_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"posted_at" timestamp with time zone,
	"post_attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backup_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"type" "job_type" NOT NULL,
	"status" "job_status" DEFAULT 'queued' NOT NULL,
	"filename" text,
	"requested_by" varchar(20),
	"requested_by_name" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "backup_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backups" (
	"id" serial PRIMARY KEY NOT NULL,
	"filename" text NOT NULL,
	"size_bytes" bigint,
	"kind" "backup_kind" NOT NULL,
	"created_by" varchar(20),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"drive_file_id" text,
	"drive_error" text,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "backups_filename_unique" UNIQUE("filename")
);
--> statement-breakpoint
CREATE TABLE "character_skills" (
	"character_id" integer NOT NULL,
	"skill_id" integer NOT NULL,
	"value" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "character_skills_character_id_skill_id_pk" PRIMARY KEY("character_id","skill_id"),
	CONSTRAINT "character_skills_value_range" CHECK ("character_skills"."value" between 0 and 1000)
);
--> statement-breakpoint
CREATE TABLE "characters" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"level" integer,
	"class_id" integer,
	"race_id" integer,
	"member_id" varchar(20) NOT NULL,
	"original_owner" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "characters_level_range" CHECK ("characters"."level" is null or ("characters"."level" between 1 and 100))
);
--> statement-breakpoint
CREATE TABLE "classes" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dkp_ledger" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"member_id" varchar(20) NOT NULL,
	"amount" integer NOT NULL,
	"reason" "ledger_reason" NOT NULL,
	"event_id" integer,
	"tracking_session_id" integer,
	"item_award_id" integer,
	"reverses_id" bigint,
	"note" text,
	"created_by" varchar(20),
	"approved_by" varchar(20),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "event_series" (
	"id" serial PRIMARY KEY NOT NULL,
	"template_id" integer NOT NULL,
	"title" text,
	"weekday" integer NOT NULL,
	"start_time" varchar(5) NOT NULL,
	"voice_channel_id" varchar(20),
	"active" boolean DEFAULT true NOT NULL,
	"created_by" varchar(20),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_templates" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"category_id" integer,
	"mob_id" integer,
	"payout_mode" "payout_mode" NOT NULL,
	"flat_amount" integer,
	"kill_amount" integer,
	"no_kill_amount" integer,
	"on_time_amount" integer,
	"hourly_amount" integer,
	"per_hour_rate" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_templates_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"template_id" integer,
	"series_id" integer,
	"payout_mode" "payout_mode" NOT NULL,
	"payout_rule" jsonb NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"channel_id" varchar(20),
	"voice_channel_id" varchar(20),
	"status" "event_status" DEFAULT 'scheduled' NOT NULL,
	"outcome" "event_outcome",
	"last_activity_at" timestamp with time zone,
	"created_by" varchar(20),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_rows" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"raw" jsonb NOT NULL,
	"discord_handle" text,
	"character_name" text,
	"class_name" text,
	"original_owner" text,
	"submitted_at" timestamp with time zone,
	"status" "import_row_status" DEFAULT 'pending' NOT NULL,
	"matched_member_id" varchar(20),
	"character_id" integer,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by" varchar(20),
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "item_awards" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" integer NOT NULL,
	"member_id" varchar(20) NOT NULL,
	"character_id" integer,
	"bid" integer NOT NULL,
	"event_id" integer,
	"entered_by" varchar(20),
	"officer_override" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"wiki_url" text,
	"image_url" text,
	"slot" text,
	"stats" jsonb,
	"usable_classes" text[],
	"drop_sources" text[],
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "items_name_unique" UNIQUE("name"),
	CONSTRAINT "items_wiki_url_unique" UNIQUE("wiki_url")
);
--> statement-breakpoint
CREATE TABLE "members" (
	"discord_id" varchar(20) PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"username" text NOT NULL,
	"avatar_url" text,
	"roles" "app_role"[] DEFAULT '{}'::app_role[] NOT NULL,
	"status" "member_status" DEFAULT 'active' NOT NULL,
	"in_server" boolean DEFAULT true NOT NULL,
	"guild_joined_at" timestamp with time zone,
	"discord_joined_at" timestamp with time zone,
	"last_message_at" timestamp with time zone,
	"departed_at" timestamp with time zone,
	"notes" text,
	"roles_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"respawn_minutes" integer NOT NULL,
	"variance_minutes" integer DEFAULT 0 NOT NULL,
	"last_death_at" timestamp with time zone,
	"last_death_by" varchar(20),
	"is_up" boolean DEFAULT false NOT NULL,
	"alert_sent_for" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mobs_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "races" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "role_history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"member_id" varchar(20) NOT NULL,
	"role" "app_role" NOT NULL,
	"granted_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"source" "role_change_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" varchar(20),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skills" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"category" "skill_category" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracking_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"member_id" varchar(20) NOT NULL,
	"mob_id" integer NOT NULL,
	"template_id" integer,
	"signed_in_at" timestamp with time zone NOT NULL,
	"signed_out_at" timestamp with time zone,
	"closed_reason" text,
	"dkp_paid" integer
);
--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_member_id_members_discord_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("discord_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_skills" ADD CONSTRAINT "character_skills_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_skills" ADD CONSTRAINT "character_skills_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_race_id_races_id_fk" FOREIGN KEY ("race_id") REFERENCES "public"."races"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_member_id_members_discord_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("discord_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_member_id_members_discord_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("discord_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_tracking_session_id_tracking_sessions_id_fk" FOREIGN KEY ("tracking_session_id") REFERENCES "public"."tracking_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_item_award_id_item_awards_id_fk" FOREIGN KEY ("item_award_id") REFERENCES "public"."item_awards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_reverses_id_dkp_ledger_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."dkp_ledger"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_series" ADD CONSTRAINT "event_series_template_id_event_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."event_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_templates" ADD CONSTRAINT "event_templates_category_id_event_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."event_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_templates" ADD CONSTRAINT "event_templates_mob_id_mobs_id_fk" FOREIGN KEY ("mob_id") REFERENCES "public"."mobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_template_id_event_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."event_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_series_id_event_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."event_series"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_matched_member_id_members_discord_id_fk" FOREIGN KEY ("matched_member_id") REFERENCES "public"."members"("discord_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_awards" ADD CONSTRAINT "item_awards_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_awards" ADD CONSTRAINT "item_awards_member_id_members_discord_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("discord_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_awards" ADD CONSTRAINT "item_awards_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_awards" ADD CONSTRAINT "item_awards_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_history" ADD CONSTRAINT "role_history_member_id_members_discord_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("discord_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD CONSTRAINT "tracking_sessions_member_id_members_discord_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("discord_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD CONSTRAINT "tracking_sessions_mob_id_mobs_id_fk" FOREIGN KEY ("mob_id") REFERENCES "public"."mobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD CONSTRAINT "tracking_sessions_template_id_event_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."event_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_event_idx" ON "attendance" USING btree ("event_id","member_id");--> statement-breakpoint
CREATE INDEX "audit_log_created_idx" ON "audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "audit_log_unposted_idx" ON "audit_log" USING btree ("id") WHERE "audit_log"."posted_at" is null;--> statement-breakpoint
CREATE INDEX "audit_log_entity_idx" ON "audit_log" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "character_skills_skill_idx" ON "character_skills" USING btree ("skill_id","value");--> statement-breakpoint
CREATE UNIQUE INDEX "characters_name_lower_uq" ON "characters" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "characters_member_idx" ON "characters" USING btree ("member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "classes_name_lower_uq" ON "classes" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "dkp_ledger_member_idx" ON "dkp_ledger" USING btree ("member_id","created_at");--> statement-breakpoint
CREATE INDEX "import_rows_batch_idx" ON "import_rows" USING btree ("batch_id","status");--> statement-breakpoint
CREATE INDEX "members_display_name_lower_idx" ON "members" USING btree (lower("display_name"));--> statement-breakpoint
CREATE INDEX "members_username_lower_idx" ON "members" USING btree (lower("username"));--> statement-breakpoint
CREATE UNIQUE INDEX "races_name_lower_uq" ON "races" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "role_history_member_idx" ON "role_history" USING btree ("member_id","role");--> statement-breakpoint
CREATE UNIQUE INDEX "skills_name_lower_uq" ON "skills" USING btree (lower("name"));