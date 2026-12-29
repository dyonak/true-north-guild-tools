CREATE TABLE "event_review_dms" (
	"guild_id" integer DEFAULT current_guild_id() NOT NULL,
	"event_id" integer NOT NULL,
	"member_id" varchar(20) NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"claimed_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"reported_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_review_dms_event_id_member_id_pk" PRIMARY KEY("event_id","member_id")
);
--> statement-breakpoint
ALTER TABLE "event_review_dms" ADD CONSTRAINT "event_review_dms_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_review_dms" ADD CONSTRAINT "event_review_dms_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_review_dms" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "guild_isolation" ON "event_review_dms" USING ("guild_id" = current_guild_id()) WITH CHECK ("guild_id" = current_guild_id());