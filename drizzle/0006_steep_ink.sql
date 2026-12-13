CREATE TYPE "public"."shipping_label_status" AS ENUM('pending', 'bought', 'voided');--> statement-breakpoint
CREATE TABLE "shipping_labels" (
	"id" uuid PRIMARY KEY NOT NULL,
	"fulfilment_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" "shipping_label_status" DEFAULT 'pending' NOT NULL,
	"service" text NOT NULL,
	"weight_grams" integer NOT NULL,
	"provider_label_id" text,
	"carrier" text,
	"tracking_number" text,
	"tracking_url" text,
	"label_url" text,
	"label_data" "bytea",
	"label_content_type" text,
	"cost_minor" integer,
	"currency" char(3),
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"bought_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipping_labels_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "shipping_labels_weight_positive" CHECK ("shipping_labels"."weight_grams" > 0),
	CONSTRAINT "shipping_labels_cost_has_currency" CHECK ("shipping_labels"."cost_minor" IS NULL OR "shipping_labels"."currency" IS NOT NULL),
	CONSTRAINT "shipping_labels_bought_has_label" CHECK ("shipping_labels"."status" = 'pending' OR ("shipping_labels"."provider_label_id" IS NOT NULL AND "shipping_labels"."bought_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "weight_grams" integer;--> statement-breakpoint
ALTER TABLE "shipping_labels" ADD CONSTRAINT "shipping_labels_fulfilment_id_fulfilments_id_fk" FOREIGN KEY ("fulfilment_id") REFERENCES "public"."fulfilments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_labels" ADD CONSTRAINT "shipping_labels_created_by_admin_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shipping_labels_fulfilment_idx" ON "shipping_labels" USING btree ("fulfilment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shipping_labels_one_live_uq" ON "shipping_labels" USING btree ("fulfilment_id") WHERE "shipping_labels"."status" IN ('pending', 'bought');--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_weight_positive" CHECK ("product_variants"."weight_grams" IS NULL OR "product_variants"."weight_grams" > 0);