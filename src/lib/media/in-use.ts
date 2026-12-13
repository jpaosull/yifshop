// A product save that points at uploaded photos holds their media_assets rows (FOR SHARE) until it commits,
// so the cleanup (src/lib/media/cleanup.ts), which locks the rows it deletes FOR UPDATE SKIP LOCKED and
// checks again for references after locking, can never delete a file a save is about to use. No
// `server-only` here: the product CLI (pnpm product add) saves through the same functions.
import { inArray } from "drizzle-orm";
import { mediaAssets, type StoreTx } from "@/db";

/** Lock the uploads these urls point at (if any are uploads) for the rest of the caller's transaction. */
export async function holdMediaInUse(
  tx: StoreTx,
  urls: readonly (string | null | undefined)[],
): Promise<void> {
  const list = [...new Set(urls.filter((u): u is string => typeof u === "string" && u !== ""))];
  if (list.length === 0) return;
  await tx
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(inArray(mediaAssets.url, list))
    .for("share");
}
