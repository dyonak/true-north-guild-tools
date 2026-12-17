CREATE TYPE "public"."audit_type" AS ENUM('roster', 'event', 'dkp', 'admin');--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "type" "audit_type";--> statement-breakpoint
UPDATE "audit_log" SET "type" = CASE
  WHEN "action" LIKE 'backup.%' OR "action" LIKE 'restore.%' OR "action" LIKE 'settings.%' THEN 'admin'::"audit_type"
  ELSE 'roster'::"audit_type"
END;--> statement-breakpoint
ALTER TABLE "audit_log" ALTER COLUMN "type" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "audit_log_type_idx" ON "audit_log" USING btree ("guild_id","type","id");
