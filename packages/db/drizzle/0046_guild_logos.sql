CREATE TABLE "guild_logos" (
	"guild_id" integer PRIMARY KEY DEFAULT current_guild_id() NOT NULL,
	"content_type" text NOT NULL,
	"data" text NOT NULL,
	"created_by" varchar(20),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "guild_logos" ADD CONSTRAINT "guild_logos_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guild_logos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "guild_logos" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
