-- audit_log and order_status_log are append-only: reject UPDATE, DELETE and TRUNCATE.
-- order_status_log rows may only disappear through the cascade from a deleted order (the parent row is
-- already gone when the cascade fires); direct deletes of live history are refused.
CREATE OR REPLACE FUNCTION shop_reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% refused)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER order_status_log_no_update BEFORE UPDATE ON order_status_log
  FOR EACH ROW EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shop_order_status_log_delete_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM orders WHERE id = OLD.order_id) THEN
    RAISE EXCEPTION 'order_status_log is append-only (DELETE refused)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER order_status_log_no_delete BEFORE DELETE ON order_status_log
  FOR EACH ROW EXECUTE FUNCTION shop_order_status_log_delete_guard();
--> statement-breakpoint
CREATE TRIGGER order_status_log_no_truncate BEFORE TRUNCATE ON order_status_log
  FOR EACH STATEMENT EXECUTE FUNCTION shop_reject_mutation();
