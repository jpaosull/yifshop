CREATE TABLE "customer_profiles" (
	"customer_id" text PRIMARY KEY NOT NULL,
	"phone" text,
	"default_address" jsonb,
	"address_market" char(2),
	"staff_note" text,
	"created_by_admin_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "draft_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cart_id" uuid NOT NULL,
	"market" char(2) NOT NULL,
	"customer_id" text,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"fulfilment_method" "fulfilment_method" DEFAULT 'delivery' NOT NULL,
	"shipping_method" text,
	"shipping_address" jsonb,
	"collection_location_id" uuid,
	"due_date" date,
	"due_slot_id" uuid,
	"gift" boolean DEFAULT false NOT NULL,
	"gift_message" text,
	"gift_wrap" boolean DEFAULT false NOT NULL,
	"gift_receipt" boolean DEFAULT false NOT NULL,
	"discount_code" text,
	"staff_discount_id" uuid,
	"staff_discount_reason" text,
	"link_sent_at" timestamp with time zone,
	"created_by_admin_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "draft_orders_cart_id_unique" UNIQUE("cart_id"),
	CONSTRAINT "draft_orders_email_lower" CHECK ("draft_orders"."email" = lower("draft_orders"."email"))
);
--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "cart_id" uuid;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_created_by_admin_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_orders" ADD CONSTRAINT "draft_orders_cart_id_carts_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."carts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_orders" ADD CONSTRAINT "draft_orders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_orders" ADD CONSTRAINT "draft_orders_collection_location_id_locations_id_fk" FOREIGN KEY ("collection_location_id") REFERENCES "public"."locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_orders" ADD CONSTRAINT "draft_orders_due_slot_id_fulfilment_slots_id_fk" FOREIGN KEY ("due_slot_id") REFERENCES "public"."fulfilment_slots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_orders" ADD CONSTRAINT "draft_orders_staff_discount_id_discounts_id_fk" FOREIGN KEY ("staff_discount_id") REFERENCES "public"."discounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_orders" ADD CONSTRAINT "draft_orders_created_by_admin_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "draft_orders_customer_id_idx" ON "draft_orders" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "draft_orders_created_at_idx" ON "draft_orders" USING btree ("created_at");