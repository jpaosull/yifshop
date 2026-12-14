CREATE TABLE "indexnow_products" (
	"product_id" uuid PRIMARY KEY NOT NULL,
	"live" boolean NOT NULL,
	"urls" text[] NOT NULL,
	"last_modified" timestamp with time zone NOT NULL,
	"notified_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "indexnow_products" ADD CONSTRAINT "indexnow_products_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;