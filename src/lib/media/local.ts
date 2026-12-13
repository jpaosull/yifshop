// Development only: uploads are written to public/uploads/ and served by `next dev` as /uploads/...
// Never used in production (src/lib/media/config.ts chooseMediaDriver): Vercel's filesystem is read-only.
import "server-only";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { MediaStorage } from "./storage";

/** Keys are made by this app (products/<uuid>/<uuid>.webp); anything else is refused. */
const SAFE_KEY = /^[a-z0-9][a-z0-9/_-]*\.[a-z0-9]+$/i;

export function localFolderStorage(root = path.join(process.cwd(), "public", "uploads")): MediaStorage {
  const fileFor = (key: string) => {
    if (!SAFE_KEY.test(key) || key.includes("..") || key.includes("//")) throw new Error("Bad media key");
    return path.join(root, ...key.split("/"));
  };
  return {
    name: "local",
    async put(key, body) {
      const file = fileFor(key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, body);
    },
    async delete(key) {
      await rm(fileFor(key), { force: true });
    },
    publicUrl: (key) => `/uploads/${key}`,
  };
}
