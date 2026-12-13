CREATE TABLE "price_history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"variant_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"country" char(2) NOT NULL,
	"amount_minor" integer,
	"sale_amount_minor" integer,
	"sale_starts_at" timestamp with time zone,
	"sale_ends_at" timestamp with time zone,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"admin_id" text,
	CONSTRAINT "price_history_amount_nonnegative" CHECK ("price_history"."amount_minor" IS NULL OR "price_history"."amount_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "prices" ADD COLUMN "sale_amount_minor" integer;--> statement-breakpoint
ALTER TABLE "prices" ADD COLUMN "sale_starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prices" ADD COLUMN "sale_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "compare_at_minor" integer;--> statement-breakpoint
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_history_lookup_idx" ON "price_history" USING btree ("variant_id","country","currency","changed_at");--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_sale_below_regular" CHECK ("prices"."sale_amount_minor" IS NULL OR ("prices"."sale_amount_minor" >= 0 AND "prices"."sale_amount_minor" < "prices"."amount_minor"));--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_sale_window_order" CHECK ("prices"."sale_starts_at" IS NULL OR "prices"."sale_ends_at" IS NULL OR "prices"."sale_ends_at" > "prices"."sale_starts_at");--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_sale_window_needs_sale" CHECK ("prices"."sale_amount_minor" IS NOT NULL OR ("prices"."sale_starts_at" IS NULL AND "prices"."sale_ends_at" IS NULL));--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_compare_at_above_price" CHECK ("order_lines"."compare_at_minor" IS NULL OR "order_lines"."compare_at_minor" > "order_lines"."unit_price_minor");--> statement-breakpoint
-- price_history is append-only: reject UPDATE and TRUNCATE; DELETE only through the cascade from a deleted
-- variant (the parent row is already gone when the cascade fires). shop_reject_mutation() is from 0001.
CREATE TRIGGER price_history_no_update BEFORE UPDATE ON price_history
  FOR EACH ROW EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shop_price_history_delete_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM product_variants WHERE id = OLD.variant_id) THEN
    RAISE EXCEPTION 'price_history is append-only (DELETE refused)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER price_history_no_delete BEFORE DELETE ON price_history
  FOR EACH ROW EXECUTE FUNCTION shop_price_history_delete_guard();
--> statement-breakpoint
CREATE TRIGGER price_history_no_truncate BEFORE TRUNCATE ON price_history
  FOR EACH STATEMENT EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint
-- Every price that exists now starts its history at the moment it was last set.
INSERT INTO price_history (variant_id, currency, country, amount_minor, changed_at)
SELECT variant_id, currency, country, amount_minor, updated_at FROM prices;
