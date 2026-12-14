CREATE TYPE "public"."return_rule" AS ENUM('standard', 'perishable', 'personalised', 'hygiene', 'custom');--> statement-breakpoint
CREATE TABLE "category_templates" (
	"category" text PRIMARY KEY NOT NULL,
	"attributes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gift_settings" (
	"market" char(2) PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"wrap_minor" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gift_settings_wrap_nonnegative" CHECK ("gift_settings"."wrap_minor" IS NULL OR "gift_settings"."wrap_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "media_assets" ALTER COLUMN "width" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ALTER COLUMN "height" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "attributes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "return_rule" "return_rule" DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "return_note" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "gift_wrap" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "attributes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "faqs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "food" jsonb;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "downloads" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "return_rule" "return_rule" DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "return_note" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "gift" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "gift_message" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "gift_wrap" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "gift_wrap_minor" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "gift_receipt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "gift_settings" ADD CONSTRAINT "gift_settings_market_markets_code_fk" FOREIGN KEY ("market") REFERENCES "public"."markets"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_return_note" CHECK ("products"."return_rule" <> 'custom' OR ("products"."return_note" IS NOT NULL AND char_length("products"."return_note") BETWEEN 1 AND 200));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_gift_wrap_nonnegative" CHECK ("orders"."gift_wrap_minor" >= 0);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_gift_wrap_needs_gift" CHECK ("orders"."gift" OR (NOT "orders"."gift_wrap" AND "orders"."gift_wrap_minor" = 0));