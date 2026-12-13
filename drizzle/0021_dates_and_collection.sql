CREATE TYPE "public"."date_choice" AS ENUM('off', 'optional', 'required');--> statement-breakpoint
CREATE TYPE "public"."fulfilment_method" AS ENUM('delivery', 'collection');--> statement-breakpoint
CREATE TABLE "fulfilment_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market" char(2) NOT NULL,
	"method" "fulfilment_method" NOT NULL,
	"date_choice" date_choice DEFAULT 'off' NOT NULL,
	"open_days" smallint[] DEFAULT '{1,2,3,4,5,6}'::smallint[] NOT NULL,
	"closed_dates" date[] DEFAULT '{}'::date[] NOT NULL,
	"cutoff_time" text,
	"min_notice_days" integer DEFAULT 1 NOT NULL,
	"max_ahead_days" integer DEFAULT 30 NOT NULL,
	"daily_order_limit" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfilment_schedules_market_method_uq" UNIQUE("market","method"),
	CONSTRAINT "fulfilment_schedules_notice_range" CHECK ("fulfilment_schedules"."min_notice_days" BETWEEN 0 AND 365),
	CONSTRAINT "fulfilment_schedules_ahead_range" CHECK ("fulfilment_schedules"."max_ahead_days" BETWEEN 1 AND 730),
	CONSTRAINT "fulfilment_schedules_daily_limit_positive" CHECK ("fulfilment_schedules"."daily_order_limit" IS NULL OR "fulfilment_schedules"."daily_order_limit" > 0),
	CONSTRAINT "fulfilment_schedules_cutoff_format" CHECK ("fulfilment_schedules"."cutoff_time" IS NULL OR "fulfilment_schedules"."cutoff_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
--> statement-breakpoint
CREATE TABLE "fulfilment_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"order_limit" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfilment_slots_times_uq" UNIQUE("schedule_id","start_time","end_time"),
	CONSTRAINT "fulfilment_slots_times_format" CHECK ("fulfilment_slots"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "fulfilment_slots"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "fulfilment_slots"."start_time" < "fulfilment_slots"."end_time"),
	CONSTRAINT "fulfilment_slots_limit_positive" CHECK ("fulfilment_slots"."order_limit" IS NULL OR "fulfilment_slots"."order_limit" > 0)
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "notice_days" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "daily_limit" integer;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "collection_point" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "collection_hours" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "collection_instructions" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "collection_ready_hours" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "collection_fees" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "fulfilment_method" "fulfilment_method" DEFAULT 'delivery' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "collection_location_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "collection_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "collection_phone" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "due_slot_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "due_slot_start" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "due_slot_end" text;--> statement-breakpoint
ALTER TABLE "fulfilment_schedules" ADD CONSTRAINT "fulfilment_schedules_market_markets_code_fk" FOREIGN KEY ("market") REFERENCES "public"."markets"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfilment_slots" ADD CONSTRAINT "fulfilment_slots_schedule_id_fulfilment_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."fulfilment_schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fulfilment_slots_schedule_idx" ON "fulfilment_slots" USING btree ("schedule_id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_collection_location_id_locations_id_fk" FOREIGN KEY ("collection_location_id") REFERENCES "public"."locations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_due_slot_id_fulfilment_slots_id_fk" FOREIGN KEY ("due_slot_id") REFERENCES "public"."fulfilment_slots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_due_date_idx" ON "orders" USING btree ("due_date") WHERE "orders"."due_date" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_notice_days_range" CHECK ("products"."notice_days" IS NULL OR "products"."notice_days" BETWEEN 0 AND 365);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_daily_limit_positive" CHECK ("products"."daily_limit" IS NULL OR "products"."daily_limit" > 0);--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_collection_point_sells" CHECK (NOT "locations"."collection_point" OR ("locations"."sells_online" AND "locations"."country" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_collection_ready_hours" CHECK ("locations"."collection_ready_hours" BETWEEN 0 AND 720);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_collection_has_point" CHECK ("orders"."fulfilment_method" <> 'collection' OR "orders"."collection_location_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_slot_has_date" CHECK (("orders"."due_slot_start" IS NULL AND "orders"."due_slot_end" IS NULL) OR "orders"."due_date" IS NOT NULL);