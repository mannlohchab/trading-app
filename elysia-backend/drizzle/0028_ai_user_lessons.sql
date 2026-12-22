CREATE TABLE "ai_user_lessons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" varchar(16) NOT NULL,
	"title" varchar(80) NOT NULL,
	"content" varchar(1200) NOT NULL,
	"source" varchar(8) DEFAULT 'AI' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_user_lessons_kind_chk" CHECK ("ai_user_lessons"."kind" in ('STRATEGY', 'CORRECTION', 'STYLE', 'TERM')),
	CONSTRAINT "ai_user_lessons_source_chk" CHECK ("ai_user_lessons"."source" in ('AI', 'USER')),
	CONSTRAINT "ai_user_lessons_title_chk" CHECK (length(btrim("ai_user_lessons"."title")) > 0),
	CONSTRAINT "ai_user_lessons_content_chk" CHECK (length(btrim("ai_user_lessons"."content")) > 0)
);
--> statement-breakpoint
ALTER TABLE "ai_user_lessons" ADD CONSTRAINT "ai_user_lessons_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_user_lessons_user_created_idx" ON "ai_user_lessons" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE TRIGGER ai_user_lessons_set_updated_at
  BEFORE UPDATE ON ai_user_lessons
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
