-- Character names are plain letters with a capital first letter: a first name
-- and, since 0054, an optional last name after one space. (This migration first
-- shipped as one word only; a database that hasn't run it yet keeps two-word
-- names, and 0054 puts back the ones an earlier run joined.)
-- Correct the names that don't fit before the check goes on: a name of two
-- words keeps both, each with a capital first letter. Any other drops accents, then
-- everything that isn't a letter, and capitalizes the first letter. A name that
-- would collide with another character in the same guild gets "x" added until
-- it is free. Each correction is written to the audit log, and the winner's
-- name stored on event items follows.
DO $$
DECLARE
  c record;
  fixed text;
  base text;
  n integer;
BEGIN
  FOR c IN SELECT "id", "guild_id", "name" FROM "characters" WHERE "name" !~ '^[A-Z][A-Za-z]*( [A-Z][A-Za-z]*)?$' ORDER BY "id" LOOP
    base := translate(btrim(regexp_replace(c."name", '\s+', ' ', 'g')),
        'àáâãäåçèéêëìíîïñòóôõöùúûüýÿÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝ',
        'aaaaaaceeeeiiiinooooouuuuyyAAAAAACEEEEIIIINOOOOOUUUUY');
    IF base ~ '^[A-Za-z]+ [A-Za-z]+$' THEN
      fixed := upper(left(base, 1)) || substr(split_part(base, ' ', 1), 2) || ' ' || upper(left(split_part(base, ' ', 2), 1)) || substr(split_part(base, ' ', 2), 2);
    ELSE
    fixed := regexp_replace(
      translate(c."name",
        'àáâãäåçèéêëìíîïñòóôõöùúûüýÿÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝ',
        'aaaaaaceeeeiiiinooooouuuuyyAAAAAACEEEEIIIINOOOOOUUUUY'),
      '[^A-Za-z]', '', 'g');
    IF fixed = '' THEN fixed := 'Character'; END IF;
    fixed := left(upper(left(fixed, 1)) || substr(fixed, 2), 32);
    END IF;
    base := fixed;
    n := 0;
    WHILE EXISTS (SELECT 1 FROM "characters" o WHERE o."guild_id" = c."guild_id" AND o."id" <> c."id" AND lower(o."name") = lower(fixed)) LOOP
      n := n + 1;
      fixed := left(base, 32 - n) || repeat('x', n);
    END LOOP;
    UPDATE "characters" SET "name" = fixed, "updated_at" = now() WHERE "id" = c."id";
    UPDATE "event_loot" SET "character_name" = fixed WHERE "character_id" = c."id";
    INSERT INTO "audit_log" ("guild_id", "actor_name", "type", "action", "entity_type", "entity_id", "summary", "before", "after", "source")
    VALUES (c."guild_id", 'System', 'roster', 'character.updated', 'character', c."id"::text,
      'System corrected the character name "' || c."name" || '" to ' || fixed || ' (names are letters only, with a capital first letter)',
      jsonb_build_object('name', c."name"), jsonb_build_object('name', fixed), 'system');
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_name_format" CHECK ("characters"."name" ~ '^[A-Z][A-Za-z]*( [A-Z][A-Za-z]*)?$');
