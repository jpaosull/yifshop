CREATE TYPE "public"."medicine_category" AS ENUM('general_sale', 'pharmacy_only');--> statement-breakpoint
CREATE TYPE "public"."medicine_clash_action" AS ENUM('block', 'review');--> statement-breakpoint
CREATE TYPE "public"."medicine_strength_unit" AS ENUM('mcg', 'mg', 'g', 'ml', 'iu', 'percent');--> statement-breakpoint
ALTER TYPE "public"."admin_role" ADD VALUE 'pharmacist';--> statement-breakpoint
CREATE TABLE "medicine_clash_rule_ingredients" (
	"rule_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	CONSTRAINT "medicine_clash_rule_ingredients_rule_id_ingredient_id_pk" PRIMARY KEY("rule_id","ingredient_id")
);
--> statement-breakpoint
CREATE TABLE "medicine_clash_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reason" text NOT NULL,
	"action" "medicine_clash_action" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "medicine_ingredients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"limits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_ingredients" (
	"product_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"strength" numeric(14, 4) NOT NULL,
	"unit" "medicine_strength_unit" NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "product_ingredients_product_id_ingredient_id_pk" PRIMARY KEY("product_id","ingredient_id"),
	CONSTRAINT "product_ingredients_strength_positive" CHECK ("product_ingredients"."strength" > 0)
);
--> statement-breakpoint
CREATE TABLE "product_medicines" (
	"product_id" uuid PRIMARY KEY NOT NULL,
	"units_per_pack" integer NOT NULL,
	"dose_form" text DEFAULT 'tablets' NOT NULL,
	"leaflet_url" text,
	"warnings" text DEFAULT '' NOT NULL,
	"questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"limits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_medicines_units_range" CHECK ("product_medicines"."units_per_pack" BETWEEN 1 AND 100000),
	CONSTRAINT "product_medicines_leaflet_https" CHECK ("product_medicines"."leaflet_url" IS NULL OR "product_medicines"."leaflet_url" ~ '^https://')
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "medicine" "medicine_category";--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "medicine" jsonb;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "health_questions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "health_answers" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "medicine_email_key" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "medicine_address_key" text;--> statement-breakpoint
ALTER TABLE "medicine_clash_rule_ingredients" ADD CONSTRAINT "medicine_clash_rule_ingredients_rule_id_medicine_clash_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."medicine_clash_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "medicine_clash_rule_ingredients" ADD CONSTRAINT "medicine_clash_rule_ingredients_ingredient_id_medicine_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."medicine_ingredients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_ingredients" ADD CONSTRAINT "product_ingredients_product_id_product_medicines_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product_medicines"("product_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_ingredients" ADD CONSTRAINT "product_ingredients_ingredient_id_medicine_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."medicine_ingredients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_medicines" ADD CONSTRAINT "product_medicines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "medicine_clash_rule_ingredients_ingredient_idx" ON "medicine_clash_rule_ingredients" USING btree ("ingredient_id");--> statement-breakpoint
CREATE UNIQUE INDEX "medicine_ingredients_name_uq" ON "medicine_ingredients" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "product_ingredients_ingredient_idx" ON "product_ingredients" USING btree ("ingredient_id");--> statement-breakpoint
CREATE INDEX "orders_medicine_email_key_idx" ON "orders" USING btree ("medicine_email_key") WHERE "orders"."medicine_email_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "orders_medicine_address_key_idx" ON "orders" USING btree ("medicine_address_key") WHERE "orders"."medicine_address_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_medicine_not_restricted" CHECK ("products"."medicine" IS NULL OR "products"."restricted" IS NULL);