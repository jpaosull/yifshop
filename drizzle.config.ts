import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";
import { resolveMigrationUrl } from "./src/lib/security/database-url";
import { shop } from "./src/shop.config";

// The same files Next.js reads: .env.local first (it wins), then .env.
config({ path: [".env.local", ".env"], quiet: true });

export default defineConfig({
  // Core's tables, and each installed module's own (src/modules/<name>/tables.ts).
  schema: ["./src/db/schema.ts", "./src/modules/*/tables.ts"],
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    // A direct (unpooled) URL when the host gives one: DDL and locks are unreliable through a pooler.
    url: resolveMigrationUrl(process.env) || `postgres://localhost:5432/${shop.id.replaceAll("-", "_")}`,
  },
});
