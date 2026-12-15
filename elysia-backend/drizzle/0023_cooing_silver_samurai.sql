ALTER TABLE "replay_sessions" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "replay_sessions" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "replay_sessions" ADD COLUMN "attempt_of" uuid;--> statement-breakpoint
ALTER TABLE "replay_sessions" ADD COLUMN "attempt_no" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "replay_sessions" ADD CONSTRAINT "replay_sessions_attempt_of_replay_sessions_id_fk" FOREIGN KEY ("attempt_of") REFERENCES "public"."replay_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "replay_sessions_attempt_idx" ON "replay_sessions" USING btree ("attempt_of");--> statement-breakpoint
-- Sessions made before the Start step existed were opened as soon as they were created.
UPDATE "replay_sessions" SET "started_at" = "created_at" WHERE "started_at" IS NULL;