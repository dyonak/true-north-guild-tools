ALTER TABLE "event_templates" ADD COLUMN "mob_specific" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Types that already have raid mob values (or must pick a mob) keep showing under each mob.
UPDATE "event_templates" SET "mob_specific" = true WHERE "requires_mob" OR "id" IN (SELECT "event_type_id" FROM "mob_payout_values");
