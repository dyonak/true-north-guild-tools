-- A character's name is now a first name and an optional last name (surname),
-- separated by one space. The full name is the character's identity.
ALTER TABLE "characters" DROP CONSTRAINT "characters_name_format";--> statement-breakpoint
-- Migration 0053 first shipped as "one word only" and joined two-word names
-- ("Foo Bar" became "FooBar"). Where that ran, put those names back from the
-- audit entry it wrote, when the character still has the joined name and the
-- two-word name is free. Each one put back is written to the audit log.
DO $$
DECLARE
  a record;
  was text;
  restored text;
BEGIN
  FOR a IN
    SELECT l."guild_id", l."entity_id"::integer AS "character_id", l."before"->>'name' AS "before_name", l."after"->>'name' AS "after_name"
    FROM "audit_log" l
    WHERE l."action" = 'character.updated' AND l."entity_type" = 'character' AND l."source" = 'system'
      AND l."summary" LIKE 'System corrected the character name %' AND l."entity_id" ~ '^[0-9]+$'
    ORDER BY l."id"
  LOOP
    was := translate(btrim(regexp_replace(a."before_name", '\s+', ' ', 'g')),
      'àáâãäåçèéêëìíîïñòóôõöùúûüýÿÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝ',
      'aaaaaaceeeeiiiinooooouuuuyyAAAAAACEEEEIIIINOOOOOUUUUY');
    CONTINUE WHEN was IS NULL OR was !~ '^[A-Za-z]+ [A-Za-z]+$';
    restored := upper(left(was, 1)) || substr(split_part(was, ' ', 1), 2) || ' ' || upper(left(split_part(was, ' ', 2), 1)) || substr(split_part(was, ' ', 2), 2);
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM "characters" c WHERE c."id" = a."character_id" AND c."guild_id" = a."guild_id" AND c."name" = a."after_name");
    CONTINUE WHEN EXISTS (SELECT 1 FROM "characters" o WHERE o."guild_id" = a."guild_id" AND o."id" <> a."character_id" AND lower(o."name") = lower(restored));
    UPDATE "characters" SET "name" = restored, "updated_at" = now() WHERE "id" = a."character_id";
    UPDATE "event_loot" SET "character_name" = restored WHERE "character_id" = a."character_id";
    INSERT INTO "audit_log" ("guild_id", "actor_name", "type", "action", "entity_type", "entity_id", "summary", "before", "after", "source")
    VALUES (a."guild_id", 'System', 'roster', 'character.updated', 'character', a."character_id"::text,
      'System put the character name ' || a."after_name" || ' back to ' || restored || ' (names can have a last name again)',
      jsonb_build_object('name', a."after_name"), jsonb_build_object('name', restored), 'system');
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_name_format" CHECK ("characters"."name" ~ '^[A-Z][A-Za-z]*( [A-Z][A-Za-z]*)?$');