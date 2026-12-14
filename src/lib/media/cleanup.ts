// Deleting uploads nothing uses any more (photos and PDF downloads). A photo or download removed from a product is not deleted straight away (undo,
// a product saved from an older tab); once an upload is MEDIA_GRACE_DAYS old and no product photo, variant
// photo, option value photo or swatch, or product download points at its url, the daily `cleanup` job deletes the file and then
// its row. Order lines don't copy photos (the cart and order pages read the product's), so orders never hold
// a reference. Only files in the storage in use are touched: rows from another driver (local uploads made
// before R2 was connected) are left alone.
//
// A save that points at an upload holds its row (holdMediaInUse, src/lib/media/in-use.ts), so it is skipped
// here; and the rows locked here are checked again for references after locking, so a save that committed
// meanwhile keeps its photo.
import "server-only";
import { sql } from "drizzle-orm";
import type { StoreDb } from "@/db";
import type { MediaStorage } from "./storage";

export const MEDIA_GRACE_DAYS = 7;

export async function purgeUnusedMedia(
  db: StoreDb,
  storage: MediaStorage | null,
  opts: { now: Date; limit: number; graceDays?: number },
): Promise<{ deleted: number; failed: number; seen: number }> {
  if (!storage) return { deleted: 0, failed: 0, seen: 0 };
  const cutoff = new Date(opts.now.getTime() - (opts.graceDays ?? MEDIA_GRACE_DAYS) * 86_400_000);
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{ id: string; key: string }>(sql`
      SELECT m.id, m.key FROM media_assets m
      WHERE m.storage = ${storage.name} AND m.created_at < ${cutoff.toISOString()}::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM products p WHERE p.photos @> jsonb_build_array(jsonb_build_object('src', m.url)))
        AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.image_src = m.url)
        AND NOT EXISTS (
          SELECT 1 FROM product_option_values ov WHERE ov.image_src = m.url OR ov.swatch_image = m.url)
        AND NOT EXISTS (
          SELECT 1 FROM products p WHERE p.downloads @> jsonb_build_array(jsonb_build_object('src', m.url)))
      ORDER BY m.created_at LIMIT ${opts.limit} FOR UPDATE OF m SKIP LOCKED`);
    // Again, now the rows are locked: this statement sees any save that committed since the one above began.
    const ids = rows.map((r) => r.id);
    const still =
      ids.length === 0
        ? []
        : await tx.execute<{ id: string }>(sql`
            SELECT m.id FROM media_assets m
            WHERE m.id IN (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})
              AND NOT EXISTS (
                SELECT 1 FROM products p WHERE p.photos @> jsonb_build_array(jsonb_build_object('src', m.url)))
              AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.image_src = m.url)
              AND NOT EXISTS (
                SELECT 1 FROM product_option_values ov WHERE ov.image_src = m.url OR ov.swatch_image = m.url)
              AND NOT EXISTS (
                SELECT 1 FROM products p WHERE p.downloads @> jsonb_build_array(jsonb_build_object('src', m.url)))`);
    const unused = new Set(still.map((r) => r.id));
    let deleted = 0;
    let failed = 0;
    for (const row of rows.filter((r) => unused.has(r.id))) {
      try {
        await storage.delete(row.key);
      } catch (err) {
        // Kept, and tried again next run.
        failed += 1;
        console.error(`[jobs] cleanup: could not delete media ${row.key}`, err);
        continue;
      }
      await tx.execute(sql`DELETE FROM media_assets WHERE id = ${row.id}`);
      deleted += 1;
    }
    return { deleted, failed, seen: rows.length };
  });
}
