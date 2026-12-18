CREATE TABLE "event_interest_nudges" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"event_id" integer NOT NULL,
	"member_id" varchar(20) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_interest_nudges_event_id_member_id_pk" PRIMARY KEY("event_id","member_id")
);
--> statement-breakpoint
ALTER TABLE "event_ticks" ADD COLUMN "missed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "synopsis_posted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "event_interest_nudges" ADD CONSTRAINT "event_interest_nudges_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_interest_nudges" ADD CONSTRAINT "event_interest_nudges_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_interest_nudges" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_interest_nudges" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());
