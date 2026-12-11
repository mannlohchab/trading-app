CREATE TYPE "public"."replay_mode" AS ENUM('practice', 'prop');--> statement-breakpoint
CREATE TYPE "public"."replay_status" AS ENUM('ACTIVE', 'PASSED', 'FAILED', 'ARCHIVED');--> statement-breakpoint
CREATE TYPE "public"."replay_trade_side" AS ENUM('LONG', 'SHORT');--> statement-breakpoint
CREATE TABLE "replay_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"mode" "replay_mode" DEFAULT 'practice' NOT NULL,
	"status" "replay_status" DEFAULT 'ACTIVE' NOT NULL,
	"currency" varchar(10) DEFAULT 'USD' NOT NULL,
	"starting_balance" numeric(30, 12) NOT NULL,
	"range_start" bigint NOT NULL,
	"range_end" bigint NOT NULL,
	"symbols" jsonb NOT NULL,
	"costs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"risk" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prop_rules" jsonb,
	"clock_time" bigint NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"share_token" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "replay_sessions_shareToken_unique" UNIQUE("share_token"),
	CONSTRAINT "replay_sessions_range_chk" CHECK ("replay_sessions"."range_start" < "replay_sessions"."range_end"),
	CONSTRAINT "replay_sessions_balance_chk" CHECK ("replay_sessions"."starting_balance" > 0),
	CONSTRAINT "replay_sessions_symbols_chk" CHECK (jsonb_array_length("replay_sessions"."symbols") BETWEEN 1 AND 6)
);
--> statement-breakpoint
CREATE TABLE "replay_trades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"symbol_key" varchar(40) NOT NULL,
	"side" "replay_trade_side" NOT NULL,
	"qty" numeric(30, 12) NOT NULL,
	"entry_price" numeric(30, 12) NOT NULL,
	"exit_price" numeric(30, 12) NOT NULL,
	"entry_time" bigint NOT NULL,
	"exit_time" bigint NOT NULL,
	"gross" numeric(30, 12) NOT NULL,
	"charges" numeric(30, 12) NOT NULL,
	"net" numeric(30, 12) NOT NULL,
	"initial_risk" numeric(30, 12),
	"r_multiple" numeric(18, 8),
	"mae" numeric(30, 12),
	"mfe" numeric(30, 12),
	"exit_reason" varchar(100),
	"legs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"voided_at" timestamp with time zone,
	"notes" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"playbook_id" text,
	"checklist" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "replay_trades_seq_chk" CHECK ("replay_trades"."seq" >= 0),
	CONSTRAINT "replay_trades_qty_chk" CHECK ("replay_trades"."qty" > 0),
	CONSTRAINT "replay_trades_price_chk" CHECK ("replay_trades"."entry_price" > 0 AND "replay_trades"."exit_price" >= 0),
	CONSTRAINT "replay_trades_exit_time_chk" CHECK ("replay_trades"."exit_time" >= "replay_trades"."entry_time"),
	CONSTRAINT "replay_trades_notes_chk" CHECK (length(coalesce("replay_trades"."notes", '')) <= 5000)
);
--> statement-breakpoint
ALTER TABLE "replay_sessions" ADD CONSTRAINT "replay_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replay_trades" ADD CONSTRAINT "replay_trades_session_id_replay_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."replay_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replay_trades" ADD CONSTRAINT "replay_trades_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "replay_sessions_user_idx" ON "replay_sessions" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "replay_trades_session_seq_uq" ON "replay_trades" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "replay_trades_session_idx" ON "replay_trades" USING btree ("session_id","created_at");--> statement-breakpoint
-- Hand-added, like every other table's trigger: drizzle-kit cannot express CREATE TRIGGER.
-- updated_at is kept current here, not by the app (drizzle/0001_triggers_and_seed.sql).
CREATE TRIGGER replay_sessions_set_updated_at
  BEFORE UPDATE ON replay_sessions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER replay_trades_set_updated_at
  BEFORE UPDATE ON replay_trades
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();