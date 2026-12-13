// An in-memory photo storage for tests: never R2, never the disk.
import { randomUUID } from "node:crypto";
import type { MediaStorage, PutOptions } from "@/lib/media/storage";

export function fakeStorage(opts: { failDelete?: (key: string) => boolean } = {}) {
  const files = new Map<string, { body: Uint8Array; opts: PutOptions }>();
  const deleted: string[] = [];
  const name = `fake-${randomUUID().slice(0, 8)}`;
  const storage: MediaStorage = {
    name,
    async put(key, body, o) {
      files.set(key, { body, opts: o });
    },
    async delete(key) {
      if (opts.failDelete?.(key)) throw new Error("storage down");
      deleted.push(key);
      files.delete(key);
    },
    publicUrl: (key) => `https://media.example.test/${name}/${key}`,
  };
  return { storage, files, deleted };
}
