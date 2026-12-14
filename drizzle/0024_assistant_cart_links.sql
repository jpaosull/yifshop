ALTER TABLE "carts" ADD COLUMN "link_token_hash" text;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "link_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_link_token_hash_unique" UNIQUE("link_token_hash");