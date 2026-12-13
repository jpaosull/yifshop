-- Product options, part 2: the rules the database keeps for options and variants, and existing variants
-- moved onto options.
--
-- Why a stored combination key: "no two variants of a product with the same combination" is a rule across
-- several variant_option_values rows. product_variants.option_key holds the variant's value ids (in
-- option-id order) and is kept by a trigger on variant_option_values; a plain UNIQUE (product_id, option_key)
-- then states the rule, Postgres checks it with an index, and the error names the constraint. It is
-- DEFERRABLE INITIALLY DEFERRED so a transaction can reassign values (generate, collapse an option) through
-- states that clash for a moment; the check runs at commit. A product without options has a null key for
-- its variant, and nulls never clash.
--
-- Existing data: every product with more than one variant and no options gets one option, "Option", whose
-- values are its variants' titles in variant order (a blank title becomes the SKU; a title repeated, ignoring
-- case, gets the SKU after it). Each variant's title is set to its value's label, which is what it showed
-- before. Products with a single variant get no options. shop_options_from_titles() does it and is safe to
-- run again (it only touches products with several variants and no options).

-- ---------- option_key: kept from variant_option_values ----------
CREATE OR REPLACE FUNCTION shop_variant_option_key(p_variant uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT string_agg(value_id::text, '.' ORDER BY option_id) FROM variant_option_values WHERE variant_id = p_variant
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shop_variant_option_values_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    UPDATE product_variants SET option_key = shop_variant_option_key(OLD.variant_id)
      WHERE id = OLD.variant_id AND option_key IS DISTINCT FROM shop_variant_option_key(OLD.variant_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE product_variants SET option_key = shop_variant_option_key(NEW.variant_id)
      WHERE id = NEW.variant_id AND option_key IS DISTINCT FROM shop_variant_option_key(NEW.variant_id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER variant_option_values_key AFTER INSERT OR UPDATE OR DELETE ON variant_option_values
  FOR EACH ROW EXECUTE FUNCTION shop_variant_option_values_sync();
--> statement-breakpoint

-- ---------- At most 3 options per product ----------
-- The product row is locked so two transactions adding an option at once can't both pass the count.
CREATE OR REPLACE FUNCTION shop_product_options_limit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM products WHERE id = NEW.product_id FOR UPDATE;
  IF (SELECT count(*) FROM product_options WHERE product_id = NEW.product_id) >= 3 THEN
    RAISE EXCEPTION 'A product can have at most 3 options' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER product_options_limit BEFORE INSERT ON product_options
  FOR EACH ROW EXECUTE FUNCTION shop_product_options_limit();
--> statement-breakpoint

-- ---------- Existing variants onto options ----------
CREATE OR REPLACE FUNCTION shop_options_from_titles() RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  p record;
  v record;
  v_option uuid;
  v_value uuid;
  v_label text;
  v_position integer;
  v_done integer := 0;
BEGIN
  FOR p IN
    SELECT pr.id FROM products pr
    WHERE (SELECT count(*) FROM product_variants x WHERE x.product_id = pr.id) > 1
      AND NOT EXISTS (SELECT 1 FROM product_options o WHERE o.product_id = pr.id)
    ORDER BY pr.id
  LOOP
    INSERT INTO product_options (product_id, name, position, kind)
      VALUES (p.id, 'Option', 0, 'buttons') RETURNING id INTO v_option;
    v_position := 0;
    FOR v IN
      SELECT id, sku, COALESCE(NULLIF(btrim(title), ''), sku) AS base
      FROM product_variants WHERE product_id = p.id ORDER BY position, sku
    LOOP
      v_label := v.base;
      IF EXISTS (SELECT 1 FROM product_option_values WHERE option_id = v_option AND lower(label) = lower(v_label)) THEN
        v_label := v.base || ' (' || v.sku || ')';
      END IF;
      INSERT INTO product_option_values (option_id, label, position)
        VALUES (v_option, v_label, v_position) RETURNING id INTO v_value;
      INSERT INTO variant_option_values (variant_id, option_id, value_id, product_id)
        VALUES (v.id, v_option, v_value, p.id);
      UPDATE product_variants SET title = v_label WHERE id = v.id AND title IS DISTINCT FROM v_label;
      v_position := v_position + 1;
    END LOOP;
    v_done := v_done + 1;
  END LOOP;
  RETURN v_done;
END;
$$;
--> statement-breakpoint
SELECT shop_options_from_titles();
--> statement-breakpoint

-- ---------- No two variants of a product with the same combination ----------
ALTER TABLE product_variants ADD CONSTRAINT product_variants_option_combination_uq
  UNIQUE (product_id, option_key) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

-- ---------- Exactly one value of each option per variant, checked at commit ----------
-- The primary key (variant_id, option_id) allows at most one; this makes it exactly one, once the
-- transaction is done (adding an option and giving every variant a value of it is one change).
CREATE OR REPLACE FUNCTION shop_check_variant_options(p_product uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_options integer;
  v_sku text;
BEGIN
  SELECT count(*) INTO v_options FROM product_options WHERE product_id = p_product;
  SELECT v.sku INTO v_sku
  FROM product_variants v
  LEFT JOIN variant_option_values x ON x.variant_id = v.id
  WHERE v.product_id = p_product
  GROUP BY v.id, v.sku
  HAVING count(x.option_id) <> v_options
  LIMIT 1;
  IF v_sku IS NOT NULL THEN
    RAISE EXCEPTION 'Variant % needs exactly one value of each of its product''s % options', v_sku, v_options
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shop_variant_options_complete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM shop_check_variant_options(OLD.product_id);
  ELSE
    PERFORM shop_check_variant_options(NEW.product_id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER variant_option_values_complete AFTER INSERT OR UPDATE OR DELETE ON variant_option_values
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shop_variant_options_complete();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER product_options_complete AFTER INSERT OR DELETE ON product_options
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shop_variant_options_complete();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER product_variants_options_complete AFTER INSERT ON product_variants
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shop_variant_options_complete();
