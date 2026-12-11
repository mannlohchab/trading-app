CREATE TABLE "replay_playbooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" varchar(60) NOT NULL,
	"description" text,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "replay_playbooks" ADD CONSTRAINT "replay_playbooks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "replay_playbooks_user_idx" ON "replay_playbooks" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE TRIGGER replay_playbooks_set_updated_at
  BEFORE UPDATE ON replay_playbooks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
