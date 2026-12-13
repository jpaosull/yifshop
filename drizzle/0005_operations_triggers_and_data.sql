-- Operations backend, part 2: the default stock location, existing stock moved into inventory_levels,
-- existing orders' units made committed or fulfilled, and the triggers that guard the new tables.
-- shop_reject_mutation() comes from 0001_append_only_logs.
--
-- Rule for existing data (docs/operations.md, "Migration of existing data"):
--   * One default location, "Main location", priority 0. The seed fills its address from shop.seller.
--   * A tracked variant (stock not null) gets one level at it: committed = units its lines took
--     (stock_taken) on orders not yet sent (awaiting_payment, paid, held, processing, or exception without a
--     shipped entry in the status log); on_hand = stock + committed. So available to sell (on_hand -
--     committed) equals the old stock figure exactly. Each level gets one opening_balance movement.
--   * Those lines get an allocation at the default location for their stock_taken.
--   * An order that was sent (status shipped or delivered, or a shipped entry in its status log) gets one
--     fulfilment at the default location with every line in full, shipped (or delivered) at the times the
--     order and its log recorded, and its lines' quantity_fulfilled = quantity. No stock moves for them: the
--     old stock figure had already left those units out.
--   * Anything else (cancelled: nothing taken; refunded before sending: the units were never put back under
--     the old rules either) keeps its stock_taken and gets no allocation.

INSERT INTO "locations" ("name", "is_default", "priority", "notes")
VALUES ('Main location', true, 0, 'Made when stock moved to locations. Rename it and check its address in the admin.');
--> statement-breakpoint
INSERT INTO "inventory_levels" ("variant_id", "location_id", "on_hand", "committed")
SELECT v."id", d."id", v."stock" + COALESCE(c."committed", 0), COALESCE(c."committed", 0)
FROM "product_variants" v
CROSS JOIN (SELECT "id" FROM "locations" WHERE "is_default") d
LEFT JOIN (
  SELECT ol."variant_id", SUM(ol."stock_taken")::int AS "committed"
  FROM "order_lines" ol
  JOIN "orders" o ON o."id" = ol."order_id"
  WHERE ol."stock_taken" > 0
    AND o."status" IN ('awaiting_payment', 'paid', 'held', 'processing', 'exception')
    AND NOT EXISTS (SELECT 1 FROM "order_status_log" s WHERE s."order_id" = o."id" AND s."to_status" = 'shipped')
  GROUP BY ol."variant_id"
) c ON c."variant_id" = v."id"
WHERE v."stock" IS NOT NULL;
--> statement-breakpoint
INSERT INTO "stock_movements" (
  "variant_id", "location_id", "reason", "on_hand_delta", "committed_delta", "on_hand_after", "committed_after",
  "unit_cost_minor", "cost_currency", "reference_type", "reference_id", "actor_type", "actor_id", "note"
)
SELECT l."variant_id", l."location_id", 'opening_balance', l."on_hand", l."committed", l."on_hand", l."committed",
  v."cost_minor", v."cost_currency", 'variant', v."id", 'system', 'migration',
  'Opening balance from product_variants.stock, plus units committed to orders not yet sent'
FROM "inventory_levels" l
JOIN "product_variants" v ON v."id" = l."variant_id";
--> statement-breakpoint
INSERT INTO "order_line_allocations" ("order_line_id", "location_id", "quantity")
SELECT ol."id", d."id", ol."stock_taken"
FROM "order_lines" ol
JOIN "orders" o ON o."id" = ol."order_id"
JOIN "product_variants" v ON v."id" = ol."variant_id"
CROSS JOIN (SELECT "id" FROM "locations" WHERE "is_default") d
WHERE ol."stock_taken" > 0
  AND v."stock" IS NOT NULL
  AND o."status" IN ('awaiting_payment', 'paid', 'held', 'processing', 'exception')
  AND NOT EXISTS (SELECT 1 FROM "order_status_log" s WHERE s."order_id" = o."id" AND s."to_status" = 'shipped');
--> statement-breakpoint
INSERT INTO "fulfilments" (
  "order_id", "location_id", "status", "carrier", "tracking_number", "tracking_url", "note",
  "shipped_at", "delivered_at", "created_at", "updated_at"
)
SELECT o."id", d."id",
  (CASE WHEN dl."delivered" THEN 'delivered' ELSE 'shipped' END)::"fulfilment_status",
  o."carrier", o."tracking_number", o."tracking_url",
  'The whole order, recorded when shipments were introduced',
  COALESCE(o."shipped_at", sl."at", o."updated_at"),
  CASE WHEN dl."delivered" THEN COALESCE(dl."at", o."updated_at") END,
  COALESCE(o."shipped_at", sl."at", o."updated_at"),
  now()
FROM "orders" o
CROSS JOIN (SELECT "id" FROM "locations" WHERE "is_default") d
LEFT JOIN LATERAL (
  SELECT MIN(s."at") AS "at" FROM "order_status_log" s WHERE s."order_id" = o."id" AND s."to_status" = 'shipped'
) sl ON true
LEFT JOIN LATERAL (
  SELECT
    (o."status" = 'delivered' OR COUNT(*) > 0) AS "delivered",
    MIN(s."at") AS "at"
  FROM "order_status_log" s WHERE s."order_id" = o."id" AND s."to_status" = 'delivered'
) dl ON true
WHERE (o."status" IN ('shipped', 'delivered') OR sl."at" IS NOT NULL)
  AND EXISTS (SELECT 1 FROM "order_lines" ol WHERE ol."order_id" = o."id");
--> statement-breakpoint
INSERT INTO "fulfilment_lines" ("fulfilment_id", "order_line_id", "quantity", "created_at")
SELECT f."id", ol."id", ol."quantity", f."created_at"
FROM "fulfilments" f
JOIN "order_lines" ol ON ol."order_id" = f."order_id";
--> statement-breakpoint
UPDATE "order_lines" ol SET "quantity_fulfilled" = fl."quantity"
FROM "fulfilment_lines" fl WHERE fl."order_line_id" = ol."id";
--> statement-breakpoint
UPDATE "orders" o SET "delivered_at" = f."delivered_at"
FROM "fulfilments" f WHERE f."order_id" = o."id" AND f."status" = 'delivered';
--> statement-breakpoint

-- ---------- Available to sell: one definition, used by the triggers and by src/lib/inventory ----------
CREATE OR REPLACE FUNCTION shop_inventory_available(p_variant uuid) RETURNS integer
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(GREATEST(l.on_hand - l.committed, 0)), 0)::int
  FROM inventory_levels l
  JOIN locations loc ON loc.id = l.location_id
  WHERE l.variant_id = p_variant AND loc.active AND loc.fulfils_orders
$$;
--> statement-breakpoint

-- ---------- product_variants.stock is a cache; a direct write becomes a count at the default location ----------
-- The inventory core sets stock to exactly shop_inventory_available(), so its writes pass through untouched.
-- Any other write (the seed, old code, tests, a variant created with a stock figure) is turned into a
-- change of on_hand at the default location so that available to sell equals the figure written, with a
-- ledger row. If other locations alone hold more than the figure, stock is set to what they hold.
CREATE OR REPLACE FUNCTION shop_variant_stock_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_default uuid;
  v_on_hand integer;
  v_committed integer;
  v_rest integer;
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
  SELECT on_hand, committed INTO v_on_hand, v_committed
    FROM inventory_levels WHERE variant_id = NEW.id AND location_id = v_default FOR UPDATE;
  v_rest := shop_inventory_available(NEW.id) - GREATEST(v_on_hand - v_committed, 0);
  v_target := v_committed + GREATEST(NEW.stock - v_rest, 0);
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
    NEW.stock := v_rest + (v_target - v_committed);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER product_variants_stock_insert AFTER INSERT ON product_variants
  FOR EACH ROW WHEN (NEW.stock IS NOT NULL) EXECUTE FUNCTION shop_variant_stock_sync();
--> statement-breakpoint
CREATE TRIGGER product_variants_stock_update BEFORE UPDATE OF stock ON product_variants
  FOR EACH ROW WHEN (NEW.stock IS NOT NULL AND NEW.stock IS DISTINCT FROM OLD.stock)
  EXECUTE FUNCTION shop_variant_stock_sync();
--> statement-breakpoint

-- ---------- stock_movements: append-only ----------
CREATE OR REPLACE FUNCTION shop_stock_movements_delete_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM product_variants WHERE id = OLD.variant_id) THEN
    RAISE EXCEPTION 'stock_movements is append-only (DELETE refused)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER stock_movements_no_update BEFORE UPDATE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION shop_stock_movements_delete_guard();
--> statement-breakpoint
CREATE TRIGGER stock_movements_no_truncate BEFORE TRUNCATE ON stock_movements
  FOR EACH STATEMENT EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint

-- ---------- return_status_log: append-only, like order_status_log ----------
CREATE OR REPLACE FUNCTION shop_return_status_log_delete_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM returns WHERE id = OLD.return_id) THEN
    RAISE EXCEPTION 'return_status_log is append-only (DELETE refused)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER return_status_log_no_update BEFORE UPDATE ON return_status_log
  FOR EACH ROW EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER return_status_log_no_delete BEFORE DELETE ON return_status_log
  FOR EACH ROW EXECUTE FUNCTION shop_return_status_log_delete_guard();
--> statement-breakpoint
CREATE TRIGGER return_status_log_no_truncate BEFORE TRUNCATE ON return_status_log
  FOR EACH STATEMENT EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint

-- ---------- Fulfilments: order_lines.quantity_fulfilled follows the shipments ----------
-- Adding a line to a fulfilment adds to quantity_fulfilled (the check on order_lines refuses more than was
-- bought); cancelling a pending fulfilment takes its lines off again. Lines are never edited, and neither
-- lines nor fulfilments are deleted except with their order.
CREATE OR REPLACE FUNCTION shop_fulfilment_line_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  f_order uuid;
  f_status fulfilment_status;
  l_order uuid;
BEGIN
  SELECT order_id, status INTO f_order, f_status FROM fulfilments WHERE id = NEW.fulfilment_id;
  SELECT order_id INTO l_order FROM order_lines WHERE id = NEW.order_line_id;
  IF f_order IS DISTINCT FROM l_order THEN
    RAISE EXCEPTION 'Order line % is not on this fulfilment''s order', NEW.order_line_id USING ERRCODE = 'check_violation';
  END IF;
  IF f_status = 'cancelled' THEN
    RAISE EXCEPTION 'A cancelled fulfilment takes no lines' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE order_lines SET quantity_fulfilled = quantity_fulfilled + NEW.quantity, updated_at = now()
    WHERE id = NEW.order_line_id;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER fulfilment_lines_count AFTER INSERT ON fulfilment_lines
  FOR EACH ROW EXECUTE FUNCTION shop_fulfilment_line_insert();
--> statement-breakpoint
CREATE TRIGGER fulfilment_lines_no_update BEFORE UPDATE ON fulfilment_lines
  FOR EACH ROW EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shop_fulfilment_line_delete_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM fulfilments WHERE id = OLD.fulfilment_id)
     AND EXISTS (SELECT 1 FROM order_lines WHERE id = OLD.order_line_id) THEN
    RAISE EXCEPTION 'fulfilment_lines are kept (DELETE refused): cancel the fulfilment instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER fulfilment_lines_no_delete BEFORE DELETE ON fulfilment_lines
  FOR EACH ROW EXECUTE FUNCTION shop_fulfilment_line_delete_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shop_fulfilment_update_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  rank_old integer := CASE OLD.status WHEN 'pending' THEN 0 WHEN 'shipped' THEN 1 WHEN 'delivered' THEN 2 ELSE 3 END;
  rank_new integer := CASE NEW.status WHEN 'pending' THEN 0 WHEN 'shipped' THEN 1 WHEN 'delivered' THEN 2 ELSE 3 END;
BEGIN
  IF NEW.order_id <> OLD.order_id THEN
    RAISE EXCEPTION 'A fulfilment cannot move to another order' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.location_id <> OLD.location_id AND OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'A sent fulfilment cannot change location' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF OLD.status = 'cancelled' THEN
      RAISE EXCEPTION 'A cancelled fulfilment stays cancelled' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'cancelled' THEN
      IF OLD.status <> 'pending' THEN
        RAISE EXCEPTION 'A fulfilment that has been sent cannot be cancelled' USING ERRCODE = 'check_violation';
      END IF;
      UPDATE order_lines ol SET quantity_fulfilled = ol.quantity_fulfilled - fl.quantity, updated_at = now()
        FROM fulfilment_lines fl WHERE fl.fulfilment_id = NEW.id AND ol.id = fl.order_line_id;
    ELSIF rank_new < rank_old THEN
      RAISE EXCEPTION 'A fulfilment cannot go from % back to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER fulfilments_update_guard BEFORE UPDATE ON fulfilments
  FOR EACH ROW EXECUTE FUNCTION shop_fulfilment_update_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shop_fulfilment_delete_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM orders WHERE id = OLD.order_id) THEN
    RAISE EXCEPTION 'fulfilments are kept (DELETE refused): cancel it instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER fulfilments_no_delete BEFORE DELETE ON fulfilments
  FOR EACH ROW EXECUTE FUNCTION shop_fulfilment_delete_guard();
