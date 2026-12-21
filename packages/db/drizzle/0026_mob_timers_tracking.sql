ALTER TABLE "mobs" ADD COLUMN "up_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD COLUMN "stopped_by" varchar(20);--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD COLUMN "character_id" integer;--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD COLUMN "notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tracking_sessions" ADD CONSTRAINT "tracking_sessions_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tracking_sessions_open_uq" ON "tracking_sessions" USING btree ("guild_id","member_id") WHERE signed_out_at is null;--> statement-breakpoint
CREATE INDEX "tracking_sessions_mob_idx" ON "tracking_sessions" USING btree ("mob_id","signed_out_at");