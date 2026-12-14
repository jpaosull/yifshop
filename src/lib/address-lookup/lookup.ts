import "server-only";
// The limits around an address lookup, wherever it is called from (the /api/address routes):
//  - only a visitor with a cart in that market can look up (the route checks), and only 3+ characters;
//  - results only in the market's countries (the country picked on the form, when there is one);
//  - a rate limit per cart and per IP, and a daily cap for the whole shop (ADDRESS_LOOKUP_DAILY_LIMIT), as a
//    cost guard; past any of them the customer types the address in;
//  - a short timeout: a slow or failing provider never holds up checkout, the form just stays manual;
//  - what the customer typed is never logged or stored.
import { z } from "zod";
import type { StoreExecutor } from "@/db";
import type { Market } from "@/lib/markets";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { rateLimitSubject } from "@/lib/security/request";
import type { AddressLookupProvider, AddressSuggestion, FoundAddress } from "./types";

/** Fewer characters than this return no matches without asking the provider. */
export const ADDRESS_LOOKUP_MIN_CHARS = 3;
/** How long the server waits for the provider before giving up. */
export const ADDRESS_LOOKUP_TIMEOUT_MS = 2500;
/** At most this many matches are shown. */
const MAX_SUGGESTIONS = 6;

const marketCode = z.string().trim().min(2).max(4);
const country = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^([A-Z]{2})?$/)
  .optional();
/** A random token per typing session (crypto.randomUUID in the browser), shared by suggest and details. */
const sessionToken = z.uuid();

export const suggestBody = z.object({
  market: marketCode,
  input: z.string().max(200),
  sessionToken,
  country,
});

export const detailsBody = z.object({
  market: marketCode,
  id: z.string().regex(/^[A-Za-z0-9_-]{1,512}$/),
  sessionToken,
});

export type LookupRefusal = "off" | "limited" | "unavailable" | "outside";
export type LookupResult<T> = { ok: true; value: T } | { ok: false; reason: LookupRefusal };

export type LookupContext = {
  db: StoreExecutor;
  provider: AddressLookupProvider | null;
  market: Market;
  /** Who is looking up: an opaque id (the cart's), never what they typed. */
  visitor: string;
  ip: string | null;
  dailyLimit: number;
  timeoutMs?: number;
  now?: Date;
};

/** The countries to search: the one picked on the form if this market delivers there, else all of them. */
export function lookupRegions(market: Market, picked?: string): readonly string[] {
  return picked && market.shipTo.includes(picked) ? [picked] : market.shipTo;
}

/** Counts one call against every limit; false when any is used up (and the provider is not asked). */
async function allowed(ctx: LookupContext): Promise<boolean> {
  const visitor = await rateLimit(ctx.db, {
    key: `address-lookup:visitor:${ctx.visitor}`,
    ...RATE_LIMITS.addressLookupPerVisitor,
  });
  if (!visitor.ok) return false;
  if (ctx.ip) {
    const ip = await rateLimit(ctx.db, {
      key: `address-lookup:ip:${rateLimitSubject(ctx.ip)}`,
      ...RATE_LIMITS.addressLookupPerIp,
    });
    if (!ip.ok) return false;
  }
  if (ctx.dailyLimit <= 0) return false;
  const day = (ctx.now ?? new Date()).toISOString().slice(0, 10);
  // 25 hours so the bucket outlives its UTC day; the next day uses a new key.
  const shop = await rateLimit(ctx.db, {
    key: `address-lookup:day:${day}`,
    limit: ctx.dailyLimit,
    windowSeconds: 25 * 60 * 60,
  });
  return shop.ok;
}

/** Runs the provider call with a deadline. Rejects on timeout, aborting the call. */
async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error("Address lookup timed out");
      ctl.abort(err);
      reject(err);
    }, ms);
  });
  try {
    return await Promise.race([run(ctl.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Logs that the provider failed, with the error's own message only (adapters never put the input in it). */
function logFailure(kind: string, provider: string, err: unknown) {
  const why = err instanceof Error ? err.message : "error";
  console.error(`Address lookup (${provider} ${kind}) failed: ${why}`);
}

export async function suggestAddresses(
  ctx: LookupContext,
  req: { input: string; sessionToken: string; country?: string },
): Promise<LookupResult<AddressSuggestion[]>> {
  const provider = ctx.provider;
  if (!provider) return { ok: false, reason: "off" };
  const input = req.input.replace(/\s+/g, " ").trim();
  if (input.length < ADDRESS_LOOKUP_MIN_CHARS) return { ok: true, value: [] };
  if (!(await allowed(ctx))) return { ok: false, reason: "limited" };
  try {
    const found = await withTimeout(ctx.timeoutMs ?? ADDRESS_LOOKUP_TIMEOUT_MS, (signal) =>
      provider.suggest({
        input,
        sessionToken: req.sessionToken,
        regionCodes: lookupRegions(ctx.market, req.country),
        language: ctx.market.locale,
        signal,
      }),
    );
    return { ok: true, value: found.slice(0, MAX_SUGGESTIONS) };
  } catch (err) {
    logFailure("suggest", provider.name, err);
    return { ok: false, reason: "unavailable" };
  }
}

export async function addressDetails(
  ctx: LookupContext,
  req: { id: string; sessionToken: string },
): Promise<LookupResult<FoundAddress>> {
  const provider = ctx.provider;
  if (!provider) return { ok: false, reason: "off" };
  if (!(await allowed(ctx))) return { ok: false, reason: "limited" };
  let found: FoundAddress | null;
  try {
    found = await withTimeout(ctx.timeoutMs ?? ADDRESS_LOOKUP_TIMEOUT_MS, (signal) =>
      provider.details({ id: req.id, sessionToken: req.sessionToken, language: ctx.market.locale, signal }),
    );
  } catch (err) {
    logFailure("details", provider.name, err);
    return { ok: false, reason: "unavailable" };
  }
  if (!found) return { ok: false, reason: "unavailable" };
  // The provider's region filter is a preference; this is the rule. Checkout would refuse it anyway.
  if (!ctx.market.shipTo.includes(found.country)) return { ok: false, reason: "outside" };
  return { ok: true, value: found };
}
