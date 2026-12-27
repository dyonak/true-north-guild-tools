ALTER TABLE "event_templates" ADD COLUMN "single_award" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "single_award" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "event_templates" SET "single_award" = true WHERE lower("name") = 'single raid event' AND "awards_dkp";--> statement-breakpoint
UPDATE "events" e SET "single_award" = true FROM "event_templates" t WHERE t."id" = e."template_id" AND t."single_award" AND e."awards_dkp" AND e."status"::text <> 'archived';
