CREATE TYPE "public"."restricted_category" AS ENUM('alcohol', 'tobacco', 'nicotine');--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'awaiting_checks' BEFORE 'held';--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "volume_ml" integer;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "abv_bp" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "restricted" "restricted_category";--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "min_age" smallint;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "restricted" "restricted_category";--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "min_age" smallint;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "birth_date" date;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "age_declared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "minimum_age" smallint;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "checks" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_volume_positive" CHECK ("product_variants"."volume_ml" IS NULL OR "product_variants"."volume_ml" > 0);--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_abv_range" CHECK ("product_variants"."abv_bp" IS NULL OR "product_variants"."abv_bp" BETWEEN 0 AND 10000);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_min_age_range" CHECK ("products"."min_age" IS NULL OR "products"."min_age" BETWEEN 1 AND 99);