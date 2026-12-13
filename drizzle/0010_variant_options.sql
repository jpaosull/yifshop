CREATE TYPE "public"."option_display" AS ENUM('buttons', 'swatch', 'dropdown');--> statement-breakpoint
CREATE TABLE "product_option_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"option_id" uuid NOT NULL,
	"label" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"swatch_color" text,
	"swatch_image" text,
	"image_src" text,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_option_values_id_option_uq" UNIQUE("id","option_id"),
	CONSTRAINT "product_option_values_label_length" CHECK (char_length("product_option_values"."label") BETWEEN 1 AND 160),
	CONSTRAINT "product_option_values_swatch_color_hex" CHECK ("product_option_values"."swatch_color" IS NULL OR "product_option_values"."swatch_color" ~ '^#[0-9a-f]{6}$')
);
--> statement-breakpoint
CREATE TABLE "product_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"kind" "option_display" DEFAULT 'buttons' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_options_id_product_uq" UNIQUE("id","product_id"),
	CONSTRAINT "product_options_name_length" CHECK (char_length("product_options"."name") BETWEEN 1 AND 60)
);
--> statement-breakpoint
CREATE TABLE "variant_option_values" (
	"variant_id" uuid NOT NULL,
	"option_id" uuid NOT NULL,
	"value_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	CONSTRAINT "variant_option_values_pk" PRIMARY KEY("variant_id","option_id")
);
--> statement-breakpoint
DROP INDEX "waitlist_email_market_product_uq";--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_id_product_uq" UNIQUE("id","product_id");--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "barcode" text;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "image_src" text;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "option_key" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "default_variant_id" uuid;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "variant_options" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "waitlist" ADD COLUMN "variant_id" uuid;--> statement-breakpoint
ALTER TABLE "waitlist" ADD COLUMN "restocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "product_option_values" ADD CONSTRAINT "product_option_values_option_id_product_options_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."product_options"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_options" ADD CONSTRAINT "product_options_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_option_values" ADD CONSTRAINT "variant_option_values_variant_fk" FOREIGN KEY ("variant_id","product_id") REFERENCES "public"."product_variants"("id","product_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_option_values" ADD CONSTRAINT "variant_option_values_option_fk" FOREIGN KEY ("option_id","product_id") REFERENCES "public"."product_options"("id","product_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_option_values" ADD CONSTRAINT "variant_option_values_value_fk" FOREIGN KEY ("value_id","option_id") REFERENCES "public"."product_option_values"("id","option_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "product_option_values_option_label_uq" ON "product_option_values" USING btree ("option_id",lower("label"));--> statement-breakpoint
CREATE UNIQUE INDEX "product_options_product_name_uq" ON "product_options" USING btree ("product_id",lower("name"));--> statement-breakpoint
CREATE INDEX "variant_option_values_value_idx" ON "variant_option_values" USING btree ("value_id");--> statement-breakpoint
CREATE INDEX "variant_option_values_product_idx" ON "variant_option_values" USING btree ("product_id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_default_variant_id_product_variants_id_fk" FOREIGN KEY ("default_variant_id") REFERENCES "public"."product_variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist" ADD CONSTRAINT "waitlist_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_email_market_variant_uq" ON "waitlist" USING btree (lower("email"),"market","variant_id") WHERE "waitlist"."variant_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "waitlist_variant_due_idx" ON "waitlist" USING btree ("variant_id") WHERE "waitlist"."variant_id" IS NOT NULL AND "waitlist"."notified_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_email_market_product_uq" ON "waitlist" USING btree (lower("email"),"market","product_id") WHERE "waitlist"."product_id" IS NOT NULL AND "waitlist"."variant_id" IS NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_barcode_format" CHECK ("product_variants"."barcode" IS NULL OR "product_variants"."barcode" ~ '^([0-9]{8}|[0-9]{12,14})$');--> statement-breakpoint
ALTER TABLE "waitlist" ADD CONSTRAINT "waitlist_variant_has_product" CHECK ("waitlist"."variant_id" IS NULL OR "waitlist"."product_id" IS NOT NULL);