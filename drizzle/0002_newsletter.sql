CREATE TABLE "newsletter_consent_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"email" text NOT NULL,
	"customer_id" text,
	"market" char(2),
	"source" text NOT NULL,
	"consent_text" text,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "newsletter_consent_events_email_lower_ck" CHECK ("newsletter_consent_events"."email" = lower("newsletter_consent_events"."email")),
	CONSTRAINT "newsletter_consent_events_kind_ck" CHECK ("newsletter_consent_events"."kind" IN ('subscribe_requested', 'subscribed', 'unsubscribed'))
);
--> statement-breakpoint
CREATE TABLE "newsletter_subscribers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"customer_id" text,
	"status" text NOT NULL,
	"market" char(2) NOT NULL,
	"source" text NOT NULL,
	"consent_text" text NOT NULL,
	"confirm_token_hash" text,
	"confirm_expires_at" timestamp with time zone,
	"subscribed_at" timestamp with time zone,
	"unsubscribed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "newsletter_subscribers_email_lower_ck" CHECK ("newsletter_subscribers"."email" = lower("newsletter_subscribers"."email")),
	CONSTRAINT "newsletter_subscribers_status_ck" CHECK ("newsletter_subscribers"."status" IN ('pending', 'subscribed', 'unsubscribed')),
	CONSTRAINT "newsletter_subscribers_pending_token_ck" CHECK (("newsletter_subscribers"."status" = 'pending') = ("newsletter_subscribers"."confirm_token_hash" IS NOT NULL AND "newsletter_subscribers"."confirm_expires_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "newsletter_subscribers" ADD CONSTRAINT "newsletter_subscribers_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "newsletter_consent_events_email_idx" ON "newsletter_consent_events" USING btree ("email");--> statement-breakpoint
CREATE INDEX "newsletter_consent_events_created_at_idx" ON "newsletter_consent_events" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "newsletter_subscribers_email_uq" ON "newsletter_subscribers" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "newsletter_subscribers_confirm_token_uq" ON "newsletter_subscribers" USING btree ("confirm_token_hash");--> statement-breakpoint
CREATE INDEX "newsletter_subscribers_customer_id_idx" ON "newsletter_subscribers" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "newsletter_subscribers_status_idx" ON "newsletter_subscribers" USING btree ("status");