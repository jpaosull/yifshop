CREATE TYPE "public"."tax_registration_status" AS ENUM('registered', 'not_registered');--> statement-breakpoint
CREATE TABLE "tax_rate_overrides" (
	"country" char(2) NOT NULL,
	"tax_class" text NOT NULL,
	"rate_bp" integer NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_rate_overrides_country_tax_class_pk" PRIMARY KEY("country","tax_class"),
	CONSTRAINT "tax_rate_overrides_country_format" CHECK ("tax_rate_overrides"."country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "tax_rate_overrides_rate_range" CHECK ("tax_rate_overrides"."rate_bp" BETWEEN 0 AND 5000)
);
--> statement-breakpoint
CREATE TABLE "tax_registrations" (
	"jurisdiction" text PRIMARY KEY NOT NULL,
	"status" "tax_registration_status" NOT NULL,
	"number" text,
	"starts_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_registrations_jurisdiction_format" CHECK ("tax_registrations"."jurisdiction" ~ '^[A-Z]{2}$'),
	CONSTRAINT "tax_registrations_not_registered_is_bare" CHECK ("tax_registrations"."status" = 'registered' OR ("tax_registrations"."number" IS NULL AND "tax_registrations"."starts_on" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "tax_class" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "tax_lines" ADD COLUMN "tax_class" text;