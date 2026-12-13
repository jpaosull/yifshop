// Product CLI. Run from the project folder:
//
//   pnpm product add --file product.json [--dry-run]
//
// Adds the product the file describes, or updates it if one with that slug exists (see import.ts, and the
// file format in .claude/skills/add-product/SKILL.md). --dry-run checks everything against the database and
// saves nothing. It uses DATABASE_URL from .env.local or .env, else the local database named after the shop.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { createStoreDb } from "@/db";
import { env } from "@/lib/security/env";
import { importProduct, ProductFileError } from "./import";

// .env.local first (it wins), then .env: the same files Next.js reads.
config({ path: [".env.local", ".env"], quiet: true });

const USAGE = "Usage: pnpm product add --file <product.json> [--dry-run]";

/** Photos given as paths under /public that aren't there. Links (https://) aren't checked. */
function missingPhotos(photos: unknown, publicDir = join(process.cwd(), "public")): string[] {
  if (!Array.isArray(photos)) return [];
  return photos
    .map((p) => (p as { src?: unknown })?.src)
    .filter((src): src is string => typeof src === "string" && src.startsWith("/"))
    .filter((src) => !existsSync(join(publicDir, src)));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: { file: { type: "string" }, "dry-run": { type: "boolean" } },
  });
  if (command !== "add" || !values.file) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(values.file, "utf8"));
  } catch (err) {
    throw new ProductFileError(
      `Could not read ${values.file} as JSON: ${err instanceof Error ? err.message : err}`,
    );
  }
  const photos = (raw as { photos?: unknown } | null)?.photos;
  for (const src of missingPhotos(photos)) console.warn(`Warning: no file at public${src}`);

  const db = createStoreDb(env.databaseUrl(), { max: 1 });
  try {
    const r = await importProduct(db, raw, { dryRun: values["dry-run"] });
    const verb = r.dryRun ? "Checked (nothing saved)" : r.created ? "Added" : "Updated";
    console.log(`${verb}: ${r.slug} (${r.productId})`);
    for (const v of r.variants) console.log(`  ${v.created ? "new" : "updated"} variant ${v.sku}`);
    if (r.untouchedSkus.length > 0) {
      console.log(`  left as they are (not in the file): ${r.untouchedSkus.join(", ")}`);
    }
    for (const w of r.warnings) console.warn(`Warning: ${w}`);
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  if (err instanceof ProductFileError) {
    console.error(`Nothing was saved.\n${err.message}`);
  } else {
    console.error(err instanceof Error ? err.message : err);
  }
  process.exit(1);
});
