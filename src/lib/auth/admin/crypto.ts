// AES-256-GCM for small secrets at rest (admin TOTP secrets). Format: v1.<iv>.<tag>.<ciphertext> (base64url).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { env } from "@/lib/security/env";

const TAG_BYTES = 16;

function keyFrom(material: string): Buffer {
  const raw = Buffer.from(material, "base64");
  if (raw.length === 32) return raw;
  // Production needs a real 32-byte base64 key. Elsewhere one is derived, since the dev fallback values
  // (and test keys) are not 32 bytes.
  if (env.enforceProd()) throw new Error("ADMIN_ENCRYPTION_KEY must be 32 bytes, base64 encoded");
  return createHash("sha256").update(material).digest();
}

export function encryptSecret(plain: string, keyMaterial: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(keyMaterial), iv, { authTagLength: TAG_BYTES });
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(box: string, keyMaterial: string): string {
  const [v, iv, tag, ct] = box.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Bad secret box");
  // A short tag would make forgery far easier; GCM accepts truncated tags unless told the length.
  const tagBuf = Buffer.from(tag, "base64url");
  if (tagBuf.length !== TAG_BYTES) throw new Error("Bad secret box");
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(keyMaterial), Buffer.from(iv, "base64url"), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAuthTag(tagBuf);
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
