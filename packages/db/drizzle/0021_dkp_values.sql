ALTER TYPE "public"."ledger_reason" ADD VALUE 'payout';--> statement-breakpoint
ALTER TYPE "public"."ledger_reason" ADD VALUE 'manual';--> statement-breakpoint
CREATE TABLE "event_type_payouts" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"event_type_id" integer NOT NULL,
	"payout_type_id" integer NOT NULL,
	"amount" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_type_payouts_event_type_id_payout_type_id_pk" PRIMARY KEY("event_type_id","payout_type_id")
);
--> statement-breakpoint
CREATE TABLE "mob_payout_values" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"mob_id" integer NOT NULL,
	"event_type_id" integer NOT NULL,
	"payout_type_id" integer NOT NULL,
	"amount" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mob_payout_values_mob_id_event_type_id_payout_type_id_pk" PRIMARY KEY("mob_id","event_type_id","payout_type_id")
);
--> statement-breakpoint
CREATE TABLE "payout_types" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"recipients" text DEFAULT 'voice' NOT NULL,
	"default_amount" integer DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD COLUMN "character_id" integer;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD COLUMN "payout_type_id" integer;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD COLUMN "tick_id" integer;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD COLUMN "loot_id" integer;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD COLUMN "label" text;--> statement-breakpoint
ALTER TABLE "event_loot" ADD COLUMN "cost" integer;--> statement-breakpoint
ALTER TABLE "event_ticks" ADD COLUMN "kind" text DEFAULT 'tick' NOT NULL;--> statement-breakpoint
ALTER TABLE "event_ticks" ADD COLUMN "mob_id" integer;--> statement-breakpoint
ALTER TABLE "event_ticks" ADD COLUMN "voice_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "payout_dirty_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "bonus_kind" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "bonus_value" double precision;--> statement-breakpoint
ALTER TABLE "event_type_payouts" ADD CONSTRAINT "event_type_payouts_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_type_payouts" ADD CONSTRAINT "event_type_payouts_event_type_id_event_templates_id_fk" FOREIGN KEY ("event_type_id") REFERENCES "public"."event_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_type_payouts" ADD CONSTRAINT "event_type_payouts_payout_type_id_payout_types_id_fk" FOREIGN KEY ("payout_type_id") REFERENCES "public"."payout_types"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mob_payout_values" ADD CONSTRAINT "mob_payout_values_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mob_payout_values" ADD CONSTRAINT "mob_payout_values_mob_id_mobs_id_fk" FOREIGN KEY ("mob_id") REFERENCES "public"."mobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mob_payout_values" ADD CONSTRAINT "mob_payout_values_event_type_id_event_templates_id_fk" FOREIGN KEY ("event_type_id") REFERENCES "public"."event_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mob_payout_values" ADD CONSTRAINT "mob_payout_values_payout_type_id_payout_types_id_fk" FOREIGN KEY ("payout_type_id") REFERENCES "public"."payout_types"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_types" ADD CONSTRAINT "payout_types_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mob_payout_values_type_idx" ON "mob_payout_values" USING btree ("event_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payout_types_name_lower_uq" ON "payout_types" USING btree ("guild_id",lower("name"));--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_payout_type_id_payout_types_id_fk" FOREIGN KEY ("payout_type_id") REFERENCES "public"."payout_types"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_tick_id_event_ticks_id_fk" FOREIGN KEY ("tick_id") REFERENCES "public"."event_ticks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dkp_ledger" ADD CONSTRAINT "dkp_ledger_loot_id_event_loot_id_fk" FOREIGN KEY ("loot_id") REFERENCES "public"."event_loot"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_ticks" ADD CONSTRAINT "event_ticks_mob_id_mobs_id_fk" FOREIGN KEY ("mob_id") REFERENCES "public"."mobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dkp_ledger_event_idx" ON "dkp_ledger" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "dkp_ledger_character_idx" ON "dkp_ledger" USING btree ("character_id");--> statement-breakpoint
ALTER TABLE "payout_types" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "payout_types" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "event_type_payouts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_type_payouts" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "mob_payout_values" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "mob_payout_values" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
-- The ledger stays append-only. The one change allowed is a link to a removed
-- event, checkpoint, item, character or payout type being cleared (ON DELETE
-- SET NULL, and purging a deleted event); amounts and everything else never change.
CREATE OR REPLACE FUNCTION dkp_ledger_block_changes() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW.id = OLD.id AND NEW.guild_id = OLD.guild_id AND NEW.member_id = OLD.member_id
    AND NEW.amount = OLD.amount AND NEW.reason = OLD.reason AND NEW.created_at = OLD.created_at
    AND NEW.tracking_session_id IS NOT DISTINCT FROM OLD.tracking_session_id
    AND NEW.item_award_id IS NOT DISTINCT FROM OLD.item_award_id
    AND NEW.reverses_id IS NOT DISTINCT FROM OLD.reverses_id
    AND NEW.note IS NOT DISTINCT FROM OLD.note
    AND NEW.label IS NOT DISTINCT FROM OLD.label
    AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by
    AND NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by
    AND (NEW.event_id IS NOT DISTINCT FROM OLD.event_id OR NEW.event_id IS NULL)
    AND (NEW.character_id IS NOT DISTINCT FROM OLD.character_id OR NEW.character_id IS NULL)
    AND (NEW.payout_type_id IS NOT DISTINCT FROM OLD.payout_type_id OR NEW.payout_type_id IS NULL)
    AND (NEW.tick_id IS NOT DISTINCT FROM OLD.tick_id OR NEW.tick_id IS NULL)
    AND (NEW.loot_id IS NOT DISTINCT FROM OLD.loot_id OR NEW.loot_id IS NULL)
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'dkp_ledger is append-only; add a reversal entry instead';
END;
$$ LANGUAGE plpgsql;
