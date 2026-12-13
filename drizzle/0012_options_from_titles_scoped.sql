-- shop_options_from_titles (drizzle/0011) for one product, or for all of them as before. The product
-- import and optionFromTitles (src/lib/catalog/options.ts) call it for one product, so the migration's
-- rule for turning variant titles into an "Option" option has a single definition.
DROP FUNCTION IF EXISTS shop_options_from_titles();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shop_options_from_titles(p_only uuid DEFAULT NULL) RETURNS integer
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
    WHERE (p_only IS NULL OR pr.id = p_only)
      AND (SELECT count(*) FROM product_variants x WHERE x.product_id = pr.id) > 1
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
