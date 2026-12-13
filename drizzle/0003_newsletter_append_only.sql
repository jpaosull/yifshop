-- newsletter_consent_events is append-only, like audit_log: reject UPDATE, DELETE and TRUNCATE.
-- shop_reject_mutation() comes from 0001_append_only_logs.
CREATE TRIGGER newsletter_consent_events_no_update BEFORE UPDATE OR DELETE ON newsletter_consent_events
  FOR EACH ROW EXECUTE FUNCTION shop_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER newsletter_consent_events_no_truncate BEFORE TRUNCATE ON newsletter_consent_events
  FOR EACH STATEMENT EXECUTE FUNCTION shop_reject_mutation();
