CREATE TABLE "item_imports" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"phase" text DEFAULT 'items' NOT NULL,
	"offset" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"items_read" integer DEFAULT 0 NOT NULL,
	"items_added" integer DEFAULT 0 NOT NULL,
	"mobs_added" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"started_by" varchar(20),
	"started_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "item_imports" ADD CONSTRAINT "item_imports_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_imports" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "item_imports" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
