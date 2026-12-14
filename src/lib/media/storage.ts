// Where uploaded photos are kept. One small interface, two drivers: Cloudflare R2 (./r2.ts, production) and a
// folder under public/ (./local.ts, development only). Which one is used: env.mediaDriver()
// (./config.ts chooseMediaDriver). Tests pass a fake.
import "server-only";
import { env } from "@/lib/security/env";

export type PutOptions = {
  contentType: string;
  cacheControl: string;
  /** e.g. `attachment; filename="care-guide.pdf"`: served as a download (R2 keeps it with the file). */
  contentDisposition?: string;
};

export type MediaStorage = {
  /** "r2" or "local" (tests: "fake"); stored on each media_assets row. */
  readonly name: string;
  put(key: string, body: Uint8Array, opts: PutOptions): Promise<void>;
  /** Removes the file; a key that is already gone is not an error. */
  delete(key: string): Promise<void>;
  /** What a product photo's src holds for this key. */
  publicUrl(key: string): string;
};

/** Files are never changed under the same key (a new upload gets a new key), so caches may keep them. */
export const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";

let cached: { driver: string; storage: MediaStorage | null } | null = null;

/** The storage uploads go to, or null when none is set up (production without R2). */
export async function getMediaStorage(): Promise<MediaStorage | null> {
  const driver = env.mediaDriver();
  if (cached?.driver === driver) return cached.storage;
  let storage: MediaStorage | null = null;
  const r2 = env.r2();
  if (driver === "r2" && r2) {
    const { r2Storage } = await import("./r2");
    storage = r2Storage(r2);
  } else if (driver === "local") {
    const { localFolderStorage } = await import("./local");
    storage = localFolderStorage();
  }
  cached = { driver, storage };
  return storage;
}
