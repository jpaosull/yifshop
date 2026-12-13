ALTER TABLE "locations" DROP CONSTRAINT "locations_default_is_live";--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "sell_limit" integer;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "sell_limit_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "sell_limit_name" text;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "max_per_order" integer;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "max_per_customer" integer;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "max_per_customer_days" integer;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "backorder" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "backorder_expected" text;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "low_stock_at" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "max_per_order" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "max_per_customer" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "max_per_customer_days" integer;--> statement-breakpoint
ALTER TABLE "inventory_levels" ADD COLUMN "held_back" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "sells_online" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- A location that didn't send orders didn't sell online either (the old flag meant both).
UPDATE "locations" SET "sells_online" = "fulfils_orders";--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "backordered" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "backorder_expected" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "buyer_email_key" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "buyer_address_key" text;--> statement-breakpoint
CREATE INDEX "order_lines_variant_id_idx" ON "order_lines" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX "orders_buyer_email_key_idx" ON "orders" USING btree ("buyer_email_key") WHERE "orders"."buyer_email_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "orders_buyer_address_key_idx" ON "orders" USING btree ("buyer_address_key") WHERE "orders"."buyer_address_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_sell_limit_valid" CHECK (("product_variants"."sell_limit" IS NULL AND "product_variants"."sell_limit_from" IS NULL) OR ("product_variants"."sell_limit" > 0 AND "product_variants"."sell_limit_from" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_max_per_order_positive" CHECK ("product_variants"."max_per_order" IS NULL OR "product_variants"."max_per_order" > 0);--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_max_per_customer_period" CHECK (("product_variants"."max_per_customer" IS NULL AND "product_variants"."max_per_customer_days" IS NULL) OR ("product_variants"."max_per_customer" > 0 AND "product_variants"."max_per_customer_days" BETWEEN 1 AND 3650));--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_low_stock_at_nonnegative" CHECK ("product_variants"."low_stock_at" IS NULL OR "product_variants"."low_stock_at" >= 0);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_max_per_order_positive" CHECK ("products"."max_per_order" IS NULL OR "products"."max_per_order" > 0);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_max_per_customer_period" CHECK (("products"."max_per_customer" IS NULL AND "products"."max_per_customer_days" IS NULL) OR ("products"."max_per_customer" > 0 AND "products"."max_per_customer_days" BETWEEN 1 AND 3650));--> statement-breakpoint
ALTER TABLE "inventory_levels" ADD CONSTRAINT "inventory_levels_held_back_nonnegative" CHECK ("inventory_levels"."held_back" >= 0);--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_sells_online_fulfils" CHECK (NOT "locations"."sells_online" OR "locations"."fulfils_orders");--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_default_is_live" CHECK (NOT "locations"."is_default" OR ("locations"."active" AND "locations"."fulfils_orders" AND "locations"."sells_online"));--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_backordered_range" CHECK ("order_lines"."backordered" >= 0 AND "order_lines"."backordered" <= "order_lines"."quantity");--> statement-breakpoint

-- ---------- Available to sell: held back and locations that don't sell online ----------
-- Per location: on_hand - committed - held_back, never below 0; only active locations that sell online.
CREATE OR REPLACE FUNCTION shop_inventory_available(p_variant uuid) RETURNS integer
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(GREATEST(l.on_hand - l.committed - l.held_back, 0)), 0)::int
  FROM inventory_levels l
  JOIN locations loc ON loc.id = l.location_id
  WHERE l.variant_id = p_variant AND loc.active AND loc.sells_online
$$;
--> statement-breakpoint

-- A direct write of product_variants.stock (see 0005) becomes a count at the default location, now leaving
-- the units held back there out of what is sold: on_hand = committed + held_back + what the figure needs from
-- this location. When the figure needs nothing from here, on_hand is lowered at most to committed + held_back
-- (never raised to cover what is held back).
CREATE OR REPLACE FUNCTION shop_variant_stock_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_default uuid;
  v_on_hand integer;
  v_committed integer;
  v_held integer;
  v_rest integer;
  v_need integer;
  v_target integer;
BEGIN
  IF NEW.stock IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND shop_inventory_available(NEW.id) = NEW.stock THEN
    RETURN NEW;
  END IF;
  SELECT id INTO v_default FROM locations WHERE is_default;
  IF v_default IS NULL THEN
    RAISE EXCEPTION 'There is no default stock location';
  END IF;
  INSERT INTO inventory_levels (variant_id, location_id) VALUES (NEW.id, v_default) ON CONFLICT DO NOTHING;
  SELECT on_hand, committed, held_back INTO v_on_hand, v_committed, v_held
    FROM inventory_levels WHERE variant_id = NEW.id AND location_id = v_default FOR UPDATE;
  v_rest := shop_inventory_available(NEW.id) - GREATEST(v_on_hand - v_committed - v_held, 0);
  v_need := GREATEST(NEW.stock - v_rest, 0);
  IF v_need > 0 THEN
    v_target := v_committed + v_held + v_need;
  ELSE
    v_target := GREATEST(v_committed, LEAST(v_on_hand, v_committed + v_held));
  END IF;
  IF v_target <> v_on_hand THEN
    UPDATE inventory_levels SET on_hand = v_target, updated_at = now()
      WHERE variant_id = NEW.id AND location_id = v_default;
    INSERT INTO stock_movements (
      variant_id, location_id, reason, on_hand_delta, committed_delta, on_hand_after, committed_after,
      unit_cost_minor, cost_currency, reference_type, reference_id, actor_type, actor_id, note
    ) VALUES (
      NEW.id, v_default,
      (CASE WHEN TG_OP = 'INSERT' THEN 'opening_balance' ELSE 'count' END)::stock_movement_reason,
      v_target - v_on_hand, 0, v_target, v_committed,
      NEW.cost_minor, NEW.cost_currency, 'variant', NEW.id, 'system', 'variant-stock',
      'Stock figure written on the variant'
    );
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.stock := v_rest + GREATEST(v_target - v_committed - v_held, 0);
  END IF;
  RETURN NEW;
END;
$$;
