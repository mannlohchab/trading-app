CREATE TABLE "mws_doc_versions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mws_doc_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"doc_id" bigint NOT NULL,
	"user_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"data" jsonb NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mws_docs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mws_docs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"kind" varchar(40) NOT NULL,
	"name" varchar(120) NOT NULL,
	"data" jsonb NOT NULL,
	"visibility" varchar(12) DEFAULT 'private' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mws_docs_visibility_chk" CHECK ("mws_docs"."visibility" IN ('private', 'public', 'protected'))
);
--> statement-breakpoint
ALTER TABLE "mws_doc_versions" ADD CONSTRAINT "mws_doc_versions_doc_id_mws_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."mws_docs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mws_doc_versions" ADD CONSTRAINT "mws_doc_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mws_docs" ADD CONSTRAINT "mws_docs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mws_doc_versions_doc_idx" ON "mws_doc_versions" USING btree ("doc_id","version" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mws_docs_user_kind_idx" ON "mws_docs" USING btree ("user_id","kind","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mws_docs_library_idx" ON "mws_docs" USING btree ("kind","visibility");--> statement-breakpoint
CREATE TRIGGER mws_docs_set_updated_at
  BEFORE UPDATE ON mws_docs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
