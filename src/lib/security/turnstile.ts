// Cloudflare Turnstile server-side verification.
// Development without TURNSTILE_SECRET_KEY: always passes (no-op). Production without it: fails closed.
import { env } from "./env";

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileResult = { success: boolean; skipped?: boolean; errors?: string[] };

export async function verifyTurnstile(
  token: string | null | undefined,
  remoteIp?: string | null,
  opts: { fetchImpl?: typeof fetch; secret?: string | null } = {},
): Promise<TurnstileResult> {
  const secret = opts.secret !== undefined ? opts.secret : env.turnstileSecret();
  if (!secret) {
    if (env.isProd()) return { success: false, errors: ["turnstile-not-configured"] };
    return { success: true, skipped: true };
  }
  if (!token || token.length > 2048) return { success: false, errors: ["missing-input-response"] };

  const body = new URLSearchParams({ secret, response: token });
  if (remoteIp) body.set("remoteip", remoteIp);
  try {
    const res = await (opts.fetchImpl ?? fetch)(VERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    return { success: data.success === true, errors: data["error-codes"] ?? [] };
  } catch {
    return { success: false, errors: ["verify-request-failed"] };
  }
}
