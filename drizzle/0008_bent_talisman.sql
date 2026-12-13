CREATE TYPE "public"."subscription_interval_unit" AS ENUM('week', 'month');--> statement-breakpoint
CREATE TYPE "public"."subscription_order_kind" AS ENUM('first', 'renewal');--> statement-breakpoint
CREATE TYPE "public"."subscription_status" AS ENUM('pending', 'active', 'paused', 'past_due', 'canceled', 'failed');--> statement-breakpoint
CREATE TABLE "product_subscription_settings" (
	"product_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"discount_bp" integer DEFAULT 0 NOT NULL,
	"intervals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_subscription_settings_discount_range" CHECK ("product_subscription_settings"."discount_bp" BETWEEN 0 AND 9000)
);
--> statement-breakpoint
CREATE TABLE "stripe_customers" (
	"customer_id" text PRIMARY KEY NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_customers_stripe_customer_id_unique" UNIQUE("stripe_customer_id")
);
--> statement-breakpoint
CREATE TABLE "stripe_products" (
	"key" text PRIMARY KEY NOT NULL,
	"stripe_product_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_products_stripe_product_id_unique" UNIQUE("stripe_product_id")
);
--> statement-breakpoint
CREATE TABLE "subscription_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subscription_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" "subscription_order_kind" NOT NULL,
	"stripe_invoice_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_orders_stripe_invoice_id_unique" UNIQUE("stripe_invoice_id"),
	CONSTRAINT "subscription_orders_subscription_order_uq" UNIQUE("subscription_id","order_id")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" text,
	"email" text NOT NULL,
	"market" char(2) NOT NULL,
	"currency" char(3) NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"title" text NOT NULL,
	"variant_title" text DEFAULT '' NOT NULL,
	"product_category" text NOT NULL,
	"personalisation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quantity" integer NOT NULL,
	"interval_unit" "subscription_interval_unit" NOT NULL,
	"interval_count" integer NOT NULL,
	"discount_bp" integer DEFAULT 0 NOT NULL,
	"unit_price_minor" integer NOT NULL,
	"shipping_method" text,
	"shipping_minor" integer DEFAULT 0 NOT NULL,
	"tax_minor" integer DEFAULT 0 NOT NULL,
	"tax_inclusive" boolean NOT NULL,
	"shipping_address" jsonb NOT NULL,
	"first_order_id" uuid NOT NULL,
	"first_order_line_id" uuid NOT NULL,
	"status" "subscription_status" DEFAULT 'pending' NOT NULL,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"next_renewal_at" timestamp with time zone,
	"paused_at" timestamp with time zone,
	"canceled_at" timestamp with time zone,
	"last_invoice_url" text,
	"last_error" text,
	"start_refusals" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_first_order_line_id_unique" UNIQUE("first_order_line_id"),
	CONSTRAINT "subscriptions_stripe_subscription_id_unique" UNIQUE("stripe_subscription_id"),
	CONSTRAINT "subscriptions_quantity_positive" CHECK ("subscriptions"."quantity" BETWEEN 1 AND 99),
	CONSTRAINT "subscriptions_interval_count_range" CHECK ("subscriptions"."interval_count" BETWEEN 1 AND 52),
	CONSTRAINT "subscriptions_amounts_nonnegative" CHECK ("subscriptions"."unit_price_minor" >= 0 AND "subscriptions"."shipping_minor" >= 0 AND "subscriptions"."tax_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "cart_lines" ADD COLUMN "subscription_interval_unit" text;--> statement-breakpoint
ALTER TABLE "cart_lines" ADD COLUMN "subscription_interval_count" integer;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "subscription_interval_unit" text;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "subscription_interval_count" integer;--> statement-breakpoint
ALTER TABLE "product_subscription_settings" ADD CONSTRAINT "product_subscription_settings_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_customers" ADD CONSTRAINT "stripe_customers_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_orders" ADD CONSTRAINT "subscription_orders_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_orders" ADD CONSTRAINT "subscription_orders_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_first_order_id_orders_id_fk" FOREIGN KEY ("first_order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_first_order_line_id_order_lines_id_fk" FOREIGN KEY ("first_order_line_id") REFERENCES "public"."order_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subscription_orders_order_id_idx" ON "subscription_orders" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "subscriptions_customer_id_idx" ON "subscriptions" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "subscriptions_status_idx" ON "subscriptions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "subscriptions_first_order_id_idx" ON "subscriptions" USING btree ("first_order_id");--> statement-breakpoint
ALTER TABLE "cart_lines" ADD CONSTRAINT "cart_lines_subscription_interval" CHECK (("cart_lines"."subscription_interval_unit" IS NULL AND "cart_lines"."subscription_interval_count" IS NULL) OR ("cart_lines"."subscription_interval_unit" IN ('week', 'month') AND "cart_lines"."subscription_interval_count" BETWEEN 1 AND 52));--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_subscription_interval" CHECK (("order_lines"."subscription_interval_unit" IS NULL AND "order_lines"."subscription_interval_count" IS NULL) OR ("order_lines"."subscription_interval_unit" IN ('week', 'month') AND "order_lines"."subscription_interval_count" BETWEEN 1 AND 52));