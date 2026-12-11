CREATE TYPE "public"."economic_impact" AS ENUM('low', 'medium', 'high', 'holiday');--> statement-breakpoint
CREATE TABLE "economic_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"event_time" bigint NOT NULL,
	"currency" varchar(10) NOT NULL,
	"title" text NOT NULL,
	"impact" "economic_impact",
	"actual" text,
	"forecast" text,
	"previous" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "economic_events_source_time_curr_title_uq" ON "economic_events" USING btree ("source","event_time","currency","title");--> statement-breakpoint
CREATE INDEX "economic_events_event_time_idx" ON "economic_events" USING btree ("event_time");--> statement-breakpoint
CREATE INDEX "economic_events_currency_event_time_idx" ON "economic_events" USING btree ("currency","event_time");--> statement-breakpoint
-- Hand-added, like every other table's trigger: drizzle-kit cannot express CREATE TRIGGER.
-- updated_at is kept current here, not by the app (drizzle/0001_triggers_and_seed.sql).
CREATE TRIGGER economic_events_set_updated_at
  BEFORE UPDATE ON economic_events
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();