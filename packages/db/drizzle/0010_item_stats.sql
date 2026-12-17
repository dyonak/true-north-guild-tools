ALTER TABLE "items" ADD COLUMN "flags" text[];--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "stats_fetched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "stats_error" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;