ALTER TABLE "locations" ADD COLUMN "region" text;--> statement-breakpoint
-- An assistant's checkout link (src/lib/cart/link.ts) stops working on the first change to its cart: any
-- line added, changed or removed, or any cart field written other than by opening the link (which moves
-- the cart to a new cookie) or giving it a link. link_expires_at NULL means "changed since".
CREATE OR REPLACE FUNCTION shop_cart_link_spent() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.link_expires_at IS NOT NULL
     AND NEW.link_expires_at IS NOT DISTINCT FROM OLD.link_expires_at
     AND NEW.link_token_hash IS NOT DISTINCT FROM OLD.link_token_hash
     AND NEW.guest_token_hash IS NOT DISTINCT FROM OLD.guest_token_hash THEN
    NEW.link_expires_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER carts_link_spent BEFORE UPDATE ON carts
  FOR EACH ROW EXECUTE FUNCTION shop_cart_link_spent();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shop_cart_line_link_spent() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE carts SET link_expires_at = NULL
    WHERE id = COALESCE(NEW.cart_id, OLD.cart_id) AND link_expires_at IS NOT NULL;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cart_lines_link_spent AFTER INSERT OR UPDATE OR DELETE ON cart_lines
  FOR EACH ROW EXECUTE FUNCTION shop_cart_line_link_spent();
