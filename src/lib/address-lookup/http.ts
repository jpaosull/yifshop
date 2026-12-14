import "server-only";
// The two routes the checkout's address search calls (src/app/api/address/*). Same-origin only, JSON in and
// out, never cached. A visitor needs an open cart in the market they look up for; the cart's id is the
// per-visitor rate-limit key. Every refusal is a plain reason the form understands: it then stays manual.
import { currentCart } from "@/lib/cart/session";
import { getDb } from "@/lib/db";
import { getMarket } from "@/lib/markets";
import { env } from "@/lib/security/env";
import { clientIp, isSameOriginRequest } from "@/lib/security/request";
import {
  addressDetails,
  detailsBody,
  type LookupContext,
  type LookupRefusal,
  suggestAddresses,
  suggestBody,
} from "./lookup";
import { getAddressLookupProvider } from "./registry";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const STATUS: Record<LookupRefusal | "invalid" | "no_cart" | "forbidden", number> = {
  off: 404,
  invalid: 400,
  forbidden: 403,
  no_cart: 403,
  outside: 422,
  limited: 429,
  unavailable: 503,
};
const refuse = (reason: keyof typeof STATUS) => json({ ok: false, reason }, STATUS[reason]);

export async function handleAddressLookup(req: Request, kind: "suggest" | "details"): Promise<Response> {
  if (!isSameOriginRequest(req)) return refuse("forbidden");
  const provider = getAddressLookupProvider();
  if (!provider) return refuse("off");
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return refuse("invalid");
  }
  const parsed = (kind === "suggest" ? suggestBody : detailsBody).safeParse(raw);
  if (!parsed.success) return refuse("invalid");
  const market = getMarket(parsed.data.market);
  if (!market) return refuse("invalid");
  const db = getDb();
  const cart = await currentCart(db, market);
  if (!cart) return refuse("no_cart");
  const ctx: LookupContext = {
    db,
    provider,
    market,
    visitor: cart.id,
    ip: clientIp(req.headers),
    dailyLimit: env.addressLookupDailyLimit(),
  };
  if (kind === "suggest" && "input" in parsed.data) {
    const r = await suggestAddresses(ctx, parsed.data);
    return r.ok ? json({ ok: true, suggestions: r.value }) : refuse(r.reason);
  }
  if (kind === "details" && "id" in parsed.data) {
    const r = await addressDetails(ctx, parsed.data);
    return r.ok ? json({ ok: true, address: r.value }) : refuse(r.reason);
  }
  return refuse("invalid");
}
