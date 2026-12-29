ALTER TABLE "event_images" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "event_images" ADD COLUMN "sha256" text;--> statement-breakpoint
ALTER TABLE "event_images" ADD COLUMN "thumb" text;--> statement-breakpoint
ALTER TABLE "event_images" ADD COLUMN "hidden_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "event_images_sha256_idx" ON "event_images" USING btree ("guild_id","sha256");--> statement-breakpoint
-- Images uploaded before the library: fingerprint them, and keep only the first copy of a file in the library.
UPDATE "event_images" SET "sha256" = encode(sha256(decode("data", 'base64')), 'hex');--> statement-breakpoint
UPDATE "event_images" i SET "hidden_at" = now()
WHERE EXISTS (SELECT 1 FROM "event_images" o WHERE o."guild_id" = i."guild_id" AND o."sha256" = i."sha256" AND o."id" < i."id");
