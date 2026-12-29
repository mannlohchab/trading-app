ALTER TABLE "paper_orders" DROP CONSTRAINT "paper_orders_tif_chk";--> statement-breakpoint
ALTER TABLE "paper_accounts" ADD COLUMN "total_swap" numeric(30, 12) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "paper_accounts" ADD COLUMN "forex_leverage" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "paper_accounts" ADD COLUMN "crypto_leverage" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "paper_accounts" ADD COLUMN "account_type" varchar(10) DEFAULT 'STANDARD' NOT NULL;--> statement-breakpoint
ALTER TABLE "paper_accounts" ADD COLUMN "margin_call_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "paper_orders" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "paper_orders" ADD COLUMN "stop_loss" numeric(30, 12);--> statement-breakpoint
ALTER TABLE "paper_orders" ADD COLUMN "take_profit" numeric(30, 12);--> statement-breakpoint
ALTER TABLE "paper_orders" ADD COLUMN "trailing_distance" numeric(30, 12);--> statement-breakpoint
ALTER TABLE "paper_orders" ADD COLUMN "trailing_anchor" numeric(30, 12);--> statement-breakpoint
ALTER TABLE "paper_orders" ADD COLUMN "parent_order_id" uuid;--> statement-breakpoint
ALTER TABLE "paper_positions" ADD COLUMN "cost_basis" numeric(30, 12) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "paper_positions" ADD COLUMN "leverage" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "paper_positions" ADD COLUMN "swap" numeric(30, 12) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "paper_positions" ADD COLUMN "swap_through" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "paper_accounts" ADD CONSTRAINT "paper_accounts_leverage_chk" CHECK ("paper_accounts"."forex_leverage" BETWEEN 1 AND 100 AND "paper_accounts"."crypto_leverage" BETWEEN 1 AND 100);--> statement-breakpoint
ALTER TABLE "paper_accounts" ADD CONSTRAINT "paper_accounts_type_chk" CHECK ("paper_accounts"."account_type" IN ('STANDARD', 'RAW'));--> statement-breakpoint
ALTER TABLE "paper_orders" ADD CONSTRAINT "paper_orders_protection_chk" CHECK (("paper_orders"."stop_loss" IS NULL OR "paper_orders"."stop_loss" > 0) AND ("paper_orders"."take_profit" IS NULL OR "paper_orders"."take_profit" > 0) AND ("paper_orders"."trailing_distance" IS NULL OR "paper_orders"."trailing_distance" > 0));--> statement-breakpoint
ALTER TABLE "paper_orders" ADD CONSTRAINT "paper_orders_tif_chk" CHECK ("paper_orders"."time_in_force" IN ('GTC', 'IOC', 'FOK', 'DAY', 'GTD'));--> statement-breakpoint
UPDATE "paper_positions" SET "cost_basis" = "collateral";
