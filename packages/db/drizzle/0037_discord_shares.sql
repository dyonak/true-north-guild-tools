CREATE TABLE "discord_shares" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"kind" text NOT NULL,
	"channel_id" varchar(20) NOT NULL,
	"requested_by" varchar(20) NOT NULL,
	"payload" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"done_at" timestamp with time zone,
	"message_id" varchar(20),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "discord_shares" ADD CONSTRAINT "discord_shares_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "discord_shares_pending_idx" ON "discord_shares" USING btree ("guild_id") WHERE "discord_shares"."done_at" is null;--> statement-breakpoint
CREATE INDEX "discord_shares_by_idx" ON "discord_shares" USING btree ("requested_by","created_at");--> statement-breakpoint
ALTER TABLE "discord_shares" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "discord_shares" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
