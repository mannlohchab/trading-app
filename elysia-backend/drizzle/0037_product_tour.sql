ALTER TABLE "user_preferences" ADD COLUMN "product_tour_seen" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- The tour is for new users: everyone already using the app counts as having seen it.
INSERT INTO "user_preferences" ("user_id", "product_tour_seen")
SELECT "id", true FROM "users" WHERE "status" <> 'PENDING_PHONE_VERIFICATION'
ON CONFLICT ("user_id") DO UPDATE SET "product_tour_seen" = true;
