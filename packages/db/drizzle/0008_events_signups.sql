CREATE TYPE "public"."signup_status" AS ENUM('going', 'tentative', 'declined');--> statement-breakpoint
CREATE TYPE "public"."tick_source" AS ENUM('voice', 'self', 'officer');--> statement-breakpoint
ALTER TYPE "public"."event_status" ADD VALUE 'closed';--> statement-breakpoint
ALTER TYPE "public"."event_status" ADD VALUE 'archived';--> statement-breakpoint
CREATE TABLE "class_groups" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_signups" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"event_id" integer NOT NULL,
	"member_id" varchar(20) NOT NULL,
	"character_id" integer,
	"status" "signup_status" NOT NULL,
	"group_id" integer,
	"waitlisted" boolean DEFAULT false NOT NULL,
	"forced" boolean DEFAULT false NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_ticks" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"event_id" integer NOT NULL,
	"idx" integer NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voice_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tick_attendance" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"tick_id" integer NOT NULL,
	"member_id" varchar(20) NOT NULL,
	"source" "tick_source" NOT NULL,
	"added_by" varchar(20),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tick_attendance_tick_id_member_id_pk" PRIMARY KEY("tick_id","member_id")
);
--> statement-breakpoint
ALTER TABLE "event_series" ALTER COLUMN "template_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "event_templates" ALTER COLUMN "payout_mode" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "payout_mode" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "payout_rule" SET DEFAULT '{}'::jsonb;--> statement-breakpoint
ALTER TABLE "classes" ADD COLUMN "group_id" integer;--> statement-breakpoint
ALTER TABLE "event_series" ADD COLUMN "config" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "event_templates" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "event_templates" ADD COLUMN "role_slots" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "event_templates" ADD COLUMN "signup_cap" integer;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "role_slots" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "signup_cap" integer;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "group_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "thread_id" varchar(20);--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "panel_message_id" varchar(20);--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "test_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "reminder_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "next_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "closed_by" varchar(20);--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "panel_dirty_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "class_groups" ADD CONSTRAINT "class_groups_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_group_id_class_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."class_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_signups" ADD CONSTRAINT "event_signups_member_fk" FOREIGN KEY ("guild_id","member_id") REFERENCES "public"."members"("guild_id","discord_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_ticks" ADD CONSTRAINT "event_ticks_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_ticks" ADD CONSTRAINT "event_ticks_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tick_attendance" ADD CONSTRAINT "tick_attendance_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tick_attendance" ADD CONSTRAINT "tick_attendance_tick_id_event_ticks_id_fk" FOREIGN KEY ("tick_id") REFERENCES "public"."event_ticks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tick_attendance" ADD CONSTRAINT "tick_attendance_member_fk" FOREIGN KEY ("guild_id","member_id") REFERENCES "public"."members"("guild_id","discord_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "class_groups_name_lower_uq" ON "class_groups" USING btree ("guild_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "event_signups_event_member_uq" ON "event_signups" USING btree ("event_id","member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_ticks_event_idx_uq" ON "event_ticks" USING btree ("event_id","idx");--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_group_id_class_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."class_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_groups" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "class_groups" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "event_signups" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_signups" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "event_ticks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_ticks" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "tick_attendance" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "tick_attendance" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
