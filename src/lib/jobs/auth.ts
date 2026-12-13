// Who may call the job routes. Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`; so can a system cron
// on another host (curl -H ...). The secret is compared in constant time.
//
//   secret set                      only a request carrying it
//   no secret, production           refused for everyone (503): a deployment must set CRON_SECRET
//   no secret, not production       only a request addressed to localhost (so `pnpm dev` works untouched)
import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/security/env";

/** Vercel documents 16 characters as the least for CRON_SECRET; a shorter one is guessable. */
export const CRON_SECRET_MIN_LENGTH = 16;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type CronAuth = { ok: true } | { ok: false; status: 401 | 503; error: string };

export type CronAuthOptions = {
  /** Defaults to env.cronSecret(). */
  secret?: string | null;
  /** Defaults to env.isProd(). */
  production?: boolean;
};

/** Constant-time equality for strings of any length: both sides are hashed first. */
function sameSecret(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function authoriseCron(request: Request, opts: CronAuthOptions = {}): CronAuth {
  const secret = opts.secret === undefined ? env.cronSecret() : opts.secret;
  const production = opts.production ?? env.isProd();

  if (!secret) {
    if (production) {
      return {
        ok: false,
        status: 503,
        error: "CRON_SECRET is not set, so scheduled jobs are refused. Set it in the host's secrets.",
      };
    }
    let host = "";
    try {
      host = new URL(request.url).hostname;
    } catch {
      // An unparseable address is not localhost.
    }
    return LOCAL_HOSTS.has(host)
      ? { ok: true }
      : { ok: false, status: 401, error: "Without CRON_SECRET only localhost may run jobs." };
  }

  if (production && secret.length < CRON_SECRET_MIN_LENGTH) {
    return {
      ok: false,
      status: 503,
      error: `CRON_SECRET is shorter than ${CRON_SECRET_MIN_LENGTH} characters, so scheduled jobs are refused.`,
    };
  }

  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/i.exec(header);
  // Compare something even when the header is missing, so a missing token costs the same as a wrong one.
  const presented = match?.[1] ?? "";
  const same = sameSecret(presented, secret);
  return match && same ? { ok: true } : { ok: false, status: 401, error: "Unauthorized." };
}
