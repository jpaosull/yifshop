// Photo storage settings, parsed. Pure (no imports), so env.ts, next.config.ts and tests share it. The values
// themselves are read from the environment in src/lib/security/env.ts (and, at build time, next.config.ts).

/** Cloudflare R2 (or any S3-compatible store) when all of its settings are present. */
export type R2Config = {
  /** https://<account>.r2.cloudflarestorage.com, or R2_ENDPOINT for another S3-compatible store. */
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Where the bucket's files are public, without a trailing slash: https://images.myshop.com */
  publicBase: string;
};

export type MediaDriverName = "r2" | "local" | "none";

/** The R2 settings, by their environment names. */
export const R2_ENV_NAMES = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
  "R2_PUBLIC_URL",
] as const;

type Vars = Partial<Record<(typeof R2_ENV_NAMES)[number] | "R2_ENDPOINT", string | null | undefined>>;

const clean = (v: string | null | undefined) => (v && v.trim() !== "" ? v.trim() : null);

/**
 * The public base URL of the bucket (R2_PUBLIC_URL), normalised: https only (http on localhost in development,
 * for MinIO), no query or fragment, no trailing slash. A path is kept (https://cdn.example.com/shop). Null when
 * unset or unusable.
 */
export function mediaPublicBase(value: string | null | undefined, isDev = false): string | null {
  const v = clean(value);
  if (!v) return null;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return null;
  }
  const localHttp = isDev && url.protocol === "http:" && /^(localhost|127\.0\.0\.1)$/.test(url.hostname);
  if (url.protocol !== "https:" && !localHttp) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** The origin of the public base (for the Content-Security-Policy), or null. */
export function mediaPublicOrigin(value: string | null | undefined, isDev = false): string | null {
  const base = mediaPublicBase(value, isDev);
  return base ? new URL(base).origin : null;
}

/**
 * The R2 settings when they are complete: keys, bucket, public URL and either the account id (the R2
 * endpoint is built from it) or R2_ENDPOINT (another S3-compatible store: AWS S3, Backblaze B2, MinIO).
 */
export function r2ConfigFrom(vars: Vars, isDev = false): R2Config | null {
  const accountId = clean(vars.R2_ACCOUNT_ID);
  const endpointOverride = clean(vars.R2_ENDPOINT);
  const accessKeyId = clean(vars.R2_ACCESS_KEY_ID);
  const secretAccessKey = clean(vars.R2_SECRET_ACCESS_KEY);
  const bucket = clean(vars.R2_BUCKET);
  const publicBase = mediaPublicBase(vars.R2_PUBLIC_URL, isDev);
  if (!accessKeyId || !secretAccessKey || !bucket || !publicBase) return null;
  let endpoint: string | null = null;
  if (endpointOverride) {
    endpoint = /^https?:\/\/[^\s/]+\/?$/i.test(endpointOverride) ? endpointOverride.replace(/\/$/, "") : null;
  } else if (accountId && /^[a-f0-9]{32}$/i.test(accountId)) {
    endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
  }
  if (!endpoint) return null;
  return { endpoint, accessKeyId, secretAccessKey, bucket, publicBase };
}

/**
 * What is wrong with the R2 settings when some are set and they don't make a working whole (for
 * `pnpm launch:check`). Empty when none are set (photos uploads simply off) or when they are complete.
 */
export function r2Problems(vars: Vars, isDev = false): string[] {
  const set = R2_ENV_NAMES.filter((n) => clean(vars[n]));
  if (set.length === 0 && !clean(vars.R2_ENDPOINT)) return [];
  if (r2ConfigFrom(vars, isDev)) return [];
  const problems: string[] = [];
  for (const n of ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "R2_PUBLIC_URL"] as const) {
    if (!clean(vars[n])) problems.push(`${n} is not set`);
  }
  if (clean(vars.R2_PUBLIC_URL) && !mediaPublicBase(vars.R2_PUBLIC_URL, isDev)) {
    problems.push("R2_PUBLIC_URL must be an https:// address (the bucket's custom domain or r2.dev URL)");
  }
  if (!clean(vars.R2_ENDPOINT) && !clean(vars.R2_ACCOUNT_ID)) problems.push("R2_ACCOUNT_ID is not set");
  else if (!clean(vars.R2_ENDPOINT) && !/^[a-f0-9]{32}$/i.test(clean(vars.R2_ACCOUNT_ID) ?? "")) {
    problems.push("R2_ACCOUNT_ID should be the 32-character account id from the Cloudflare dashboard");
  } else if (clean(vars.R2_ENDPOINT) && !/^https?:\/\/[^\s/]+\/?$/i.test(clean(vars.R2_ENDPOINT) ?? "")) {
    problems.push("R2_ENDPOINT should be an address like https://s3.eu-west-1.amazonaws.com");
  }
  return problems;
}

/**
 * Which storage uploads go to: R2 when its settings are complete; the local folder (public/uploads) in
 * development; otherwise none (the admin can still add photos by URL). Local is never used in production:
 * Vercel's filesystem is read-only and files written there would vanish.
 */
export function chooseMediaDriver(opts: { r2: R2Config | null; isProd: boolean }): MediaDriverName {
  if (opts.r2) return "r2";
  return opts.isProd ? "none" : "local";
}
