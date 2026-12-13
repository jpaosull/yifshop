// Deleting uploads nothing uses any more. A photo removed from a product is not deleted straight away (undo,
// a product saved from an older tab); once an upload is MEDIA_GRACE_DAYS old and no product photo, variant
// photo or option value photo or swatch points at its url, the daily `cleanup` job deletes the file and then
// its row. Order lines don't copy photos (the cart and order pages read the product's), so orders never hold
// a reference. Only files in the storage in use are touched: rows from another driver (local uploads made
// before R2 was connected) are left alone.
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
      ORDER BY m.created_at LIMIT ${opts.limit} FOR UPDATE OF m SKIP LOCKED`);
    let deleted = 0;
    let failed = 0;
    for (const row of rows) {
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
