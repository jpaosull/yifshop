ALTER TABLE "discounts" ADD COLUMN "max_amount_minor" integer;--> statement-breakpoint
ALTER TABLE "draft_orders" ADD COLUMN "staff_discount_removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "draft_orders" ADD COLUMN "link_opened_at" timestamp with time zone;