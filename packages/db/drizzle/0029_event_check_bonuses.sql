ALTER TABLE "events" ADD COLUMN "bonuses" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- Events still to pay out keep their old whole-event bonus as one on all checks (flat now pays at each check, not once).
UPDATE "events" SET "bonuses" = jsonb_build_object('all', jsonb_build_object('kind', "bonus_kind", 'value', "bonus_value")) WHERE "bonus_kind" IS NOT NULL AND "bonus_value" > 0 AND "status"::text <> 'archived';
