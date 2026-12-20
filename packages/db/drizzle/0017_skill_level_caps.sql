-- Characters cap at level 60 and skills at 300. Clamp any existing values above the new caps so the checks can be added.
UPDATE "character_skills" SET "value" = 300 WHERE "value" > 300;--> statement-breakpoint
UPDATE "characters" SET "level" = 60 WHERE "level" > 60;--> statement-breakpoint
ALTER TABLE "character_skills" DROP CONSTRAINT "character_skills_value_range";--> statement-breakpoint
ALTER TABLE "characters" DROP CONSTRAINT "characters_level_range";--> statement-breakpoint
ALTER TABLE "character_skills" ADD CONSTRAINT "character_skills_value_range" CHECK ("character_skills"."value" between 0 and 300);--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_level_range" CHECK ("characters"."level" is null or ("characters"."level" between 1 and 60));