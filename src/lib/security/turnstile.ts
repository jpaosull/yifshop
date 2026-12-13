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

/**
 * Cloudflare's published Turnstile test keys and what each does
 * (https://developers.cloudflare.com/turnstile/troubleshooting/testing/). None belongs on a live shop: the
 * "passes" ones let every bot through, the others turn real customers away.
 */
const TEST_SITE_KEYS: Record<string, string> = {
  "1x00000000000000000000AA": "always passes",
  "1x00000000000000000000BB": "always passes (invisible)",
  "2x00000000000000000000AB": "always blocks",
  "2x00000000000000000000BB": "always blocks (invisible)",
  "3x00000000000000000000FF": "always shows an interactive challenge",
};
const TEST_SECRETS: Record<string, string> = {
  "1x0000000000000000000000000000000AA": "always passes",
  "2x0000000000000000000000000000000AA": "always fails",
  "3x0000000000000000000000000000000AA": 'always fails with "token already spent"',
};

/** What is wrong when the configured keys are Cloudflare's test keys (for launch:check), or null. */
export function turnstileTestKeyProblem(siteKey: string | null, secret: string | null): string | null {
  const parts: string[] = [];
  const site = siteKey ? TEST_SITE_KEYS[siteKey] : undefined;
  const sec = secret ? TEST_SECRETS[secret] : undefined;
  if (site) parts.push(`the site key is Cloudflare's test key that ${site}`);
  if (sec) parts.push(`the secret is Cloudflare's test secret that ${sec}`);
  if (parts.length === 0) return null;
  const lets = site?.startsWith("always passes") || sec === "always passes";
  const blocks =
    (site !== undefined && !site.startsWith("always passes")) ||
    (sec !== undefined && sec !== "always passes");
  const effect = [
    lets ? "the bot check lets every bot through" : null,
    blocks ? "real visitors are blocked or challenged every time" : null,
  ]
    .filter(Boolean)
    .join(", and ");
  return `Turnstile: ${parts.join("; ")}, so ${effect}.`;
}
