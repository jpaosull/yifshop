import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@/": fileURLToPath(new URL("./src/", import.meta.url)),
      // Next.js handles `server-only` itself; outside Next it throws on import, so stub it for tests.
      "server-only": fileURLToPath(new URL("./test/support/empty.ts", import.meta.url)),
    },
  },
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
    // *.live.test.ts call real services; run them with LIVE=1 (they also skip themselves without it).
    exclude: process.env.LIVE === "1" ? ["node_modules/**"] : ["**/*.live.test.ts", "node_modules/**"],
    globalSetup: ["./test/support/global-setup.ts"],
    environment: "node",
    // Test files share one database; some assert on global counts (e.g. "last active owner").
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
