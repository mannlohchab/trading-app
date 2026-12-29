CREATE TABLE "ai_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"key" varchar(80) NOT NULL,
	"title" varchar(120) NOT NULL,
	"detail" varchar(600) NOT NULL,
	"evidence" jsonb NOT NULL,
	"status" varchar(12) DEFAULT 'NEW' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_insights_status_chk" CHECK ("ai_insights"."status" in ('NEW', 'CONFIRMED', 'DISMISSED')),
	CONSTRAINT "ai_insights_title_chk" CHECK (length(btrim("ai_insights"."title")) > 0)
);
--> statement-breakpoint
CREATE TABLE "ai_conversation_summaries" (
	"conversation_id" uuid PRIMARY KEY NOT NULL,
	"summary" text NOT NULL,
	"through" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_insights" ADD CONSTRAINT "ai_insights_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversation_summaries" ADD CONSTRAINT "ai_conversation_summaries_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_insights_user_key_idx" ON "ai_insights" USING btree ("user_id","key");--> statement-breakpoint
CREATE INDEX "ai_insights_user_updated_idx" ON "ai_insights" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE TRIGGER ai_insights_set_updated_at
  BEFORE UPDATE ON ai_insights
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
