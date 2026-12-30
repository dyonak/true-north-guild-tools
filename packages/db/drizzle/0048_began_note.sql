ALTER TABLE "events" ADD COLUMN "began_note_at" timestamp with time zone;--> statement-breakpoint
-- Raids already under way or over don't get a late "has begun" note.
UPDATE "events" SET "began_note_at" = now() WHERE "status"::text <> 'scheduled';
