CREATE TABLE "replay_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"symbol_key" varchar(40) NOT NULL,
	"order_id" integer NOT NULL,
	"side" varchar(4) NOT NULL,
	"order_type" varchar(12) NOT NULL,
	"qty" numeric(30, 12) NOT NULL,
	"price" numeric(30, 12),
	"placed_time" bigint NOT NULL,
	"cancelled_time" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "replay_orders_qty_chk" CHECK ("replay_orders"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "replay_activity" (
	"session_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"active_ms" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "replay_activity_session_id_day_pk" PRIMARY KEY("session_id","day")
);
--> statement-breakpoint
ALTER TABLE "replay_sessions" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "replay_trades" ADD COLUMN "entry_type" varchar(12);--> statement-breakpoint
ALTER TABLE "replay_orders" ADD CONSTRAINT "replay_orders_session_id_replay_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."replay_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replay_orders" ADD CONSTRAINT "replay_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replay_activity" ADD CONSTRAINT "replay_activity_session_id_replay_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."replay_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replay_activity" ADD CONSTRAINT "replay_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "replay_orders_session_order_uq" ON "replay_orders" USING btree ("session_id","symbol_key","order_id");--> statement-breakpoint
CREATE INDEX "replay_orders_user_idx" ON "replay_orders" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "replay_activity_user_idx" ON "replay_activity" USING btree ("user_id","day");--> statement-breakpoint
CREATE INDEX "replay_trades_user_idx" ON "replay_trades" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "replay_sessions" ADD CONSTRAINT "replay_sessions_description_chk" CHECK (length(coalesce("replay_sessions"."description", '')) <= 2000);