CREATE TABLE "character_keys" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"character_id" integer NOT NULL,
	"key_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "character_keys_character_id_key_id_pk" PRIMARY KEY("character_id","key_id")
);
--> statement-breakpoint
CREATE TABLE "keys" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"name" text NOT NULL,
	"wiki_url" text NOT NULL,
	"is_raid" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "character_keys" ADD CONSTRAINT "character_keys_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_keys" ADD CONSTRAINT "character_keys_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_keys" ADD CONSTRAINT "character_keys_key_id_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "keys" ADD CONSTRAINT "keys_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "character_keys_key_idx" ON "character_keys" USING btree ("key_id");--> statement-breakpoint
CREATE UNIQUE INDEX "keys_name_lower_uq" ON "keys" USING btree ("guild_id",lower("name"));--> statement-breakpoint
ALTER TABLE "keys" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "keys" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
--> statement-breakpoint
ALTER TABLE "character_keys" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "character_keys" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
