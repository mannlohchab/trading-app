ALTER TABLE "journal_entries" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "journals" ADD COLUMN "is_main" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "journals_user_main_idx" ON "journals" USING btree ("user_id") WHERE "journals"."is_main";