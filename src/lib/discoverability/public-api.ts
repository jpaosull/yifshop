// The read-only public API (/api/public, docs/discoverability.md), version 1: products shown in a market
// (search, filter, pages), one product in full, and the policies with the delivery options. No customer
// data, nothing an admin screen alone shows. Each handler takes the database so tests can call it directly;
// the routes add the per-IP limit and CORS (./http.ts).
import { z } from "zod";
import type { StoreExecutor } from "@/db";
import { getShopProduct, listShopProducts } from "@/lib/catalog";
import { AVAILABILITIES } from "@/lib/catalog/availability";
import { checkoutAvailability } from "@/lib/checkout/config";
import { listShippingOptions } from "@/lib/checkout/pricing";
import { listCollectionPoints } from "@/lib/collection/points";
import { DEFAULT_MARKET, getMarket, MARKET_CODES, type Market, marketPath } from "@/lib/markets";
import { getChangeWindowMinutes } from "@/lib/orders/change-window";
import { shop } from "@/shop.config";
import { apiJson } from "./http";
import { PUBLIC_API_VERSION } from "./llms";
import { policyTexts } from "./policies";
import { publicMoney, publicProduct } from "./public-product";

export const MAX_PER_PAGE = 100;

const marketParam = z
  .string()
  .trim()
  .toLowerCase()
  .optional()
  .transform((v) => v ?? DEFAULT_MARKET)
  .refine((v) => getMarket(v) !== null, { message: `market must be one of ${MARKET_CODES.join(", ")}` })
  .transform((v) => getMarket(v)!);

export const productsQuery = z.object({
  market: marketParam,
  category: z.string().trim().max(60).optional(),
  availability: z.enum(AVAILABILITIES).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  per_page: z.coerce.number().int().min(1).max(MAX_PER_PAGE).default(24),
});

const marketQuery = z.object({ market: marketParam });

function query(url: URL): Record<string, string> {
  // Object.fromEntries defines own properties, so a query key can't reach the prototype.
  return Object.fromEntries([...url.searchParams].filter(([, v]) => v !== ""));
}

function badRequest(error: z.ZodError): Response {
  return apiJson(
    {
      version: PUBLIC_API_VERSION,
      error: "bad_request",
      message: error.issues.map((i) => `${i.path.join(".") || "query"}: ${i.message}`).join("; "),
    },
    { status: 400 },
  );
}

const marketInfo = (m: Market) => ({
  code: m.code,
  name: m.name,
  currency: m.currency,
  taxIncluded: m.taxInclusive,
});

export async function listProductsApi(db: StoreExecutor, url: URL, origin: string): Promise<Response> {
  const parsed = productsQuery.safeParse(query(url));
  if (!parsed.success) return badRequest(parsed.error);
  const { market, page, per_page: perPage, category, availability, q } = parsed.data;
  // One more than the page, to know whether there is a next page.
  const rows = await listShopProducts(db, market, {
    category,
    availability,
    search: q,
    listedOnly: true,
    limit: perPage + 1,
    offset: (page - 1) * perPage,
  });
  const more = rows.length > perPage;
  const next = new URL(url);
  next.searchParams.set("page", String(page + 1));
  return apiJson({
    version: PUBLIC_API_VERSION,
    market: marketInfo(market),
    page,
    perPage,
    products: rows.slice(0, perPage).map((p) => publicProduct(p, market, origin)),
    next: more ? `${origin}${next.pathname}${next.search}` : null,
  });
}

export async function getProductApi(
  db: StoreExecutor,
  url: URL,
  slug: string,
  origin: string,
): Promise<Response> {
  const parsed = marketQuery.safeParse(query(url));
  if (!parsed.success) return badRequest(parsed.error);
  const market = parsed.data.market;
  const product = /^[a-z0-9-]{1,200}$/.test(slug) ? await getShopProduct(db, market, slug) : null;
  if (!product)
    return apiJson(
      { version: PUBLIC_API_VERSION, error: "not_found", message: `No product ${slug} in ${market.name}` },
      { status: 404 },
    );
  return apiJson({
    version: PUBLIC_API_VERSION,
    market: marketInfo(market),
    product: publicProduct(product, market, origin, { full: true }),
  });
}

export async function policiesApi(db: StoreExecutor, url: URL, origin: string): Promise<Response> {
  const parsed = marketQuery.safeParse(query(url));
  if (!parsed.success) return badRequest(parsed.error);
  return apiJson({ version: PUBLIC_API_VERSION, ...(await shopPolicies(db, parsed.data.market, origin)) });
}

/**
 * The seller, returns, delivery options, collection points and policy pages of one market: what the public
 * API's /policies answers and the shopping MCP server's get_policies and get_delivery_options read.
 */
export async function shopPolicies(db: StoreExecutor, m: Market, origin: string) {
  const [avail, delivery, collection, texts, changeOrderMinutes] = await Promise.all([
    checkoutAvailability(db, m.code),
    listShippingOptions(db, m.key, m.currency),
    listCollectionPoints(db, m),
    policyTexts(m, origin),
    getChangeWindowMinutes(db),
  ]);
  return {
    market: { ...marketInfo(m), takingOrders: avail.open, deliversTo: [...m.shipTo] },
    seller: {
      name: shop.name,
      legalName: shop.seller.legalName,
      address: [...shop.seller.address],
      vatNumber: shop.seller.vatNumber,
      email: shop.supportEmail,
    },
    returns: {
      // At least the 14 days consumer law gives in Ireland, the EU and the UK; the shop's own figure in the US.
      windowDays: m.code === "us" ? shop.returnWindowDays : Math.max(14, shop.returnWindowDays),
      changeOrderMinutes,
      url: `${origin}${marketPath(m.code, "/legal/returns")}`,
    },
    delivery: delivery.map((o) => ({
      method: o.method,
      price: publicMoney(o.amountMinor, m),
      freeOver: o.freeOverMinor === null ? null : publicMoney(o.freeOverMinor, m),
      minDays: o.minDays,
      maxDays: o.maxDays,
    })),
    collection: collection.map((p) => ({
      name: p.name,
      address: p.addressLines,
      country: p.country,
      hours: p.hours,
      readyHours: p.readyHours,
      fee: publicMoney(p.feeMinor, m),
    })),
    policies: texts.map((t) => ({
      slug: t.slug,
      title: t.title,
      description: t.description,
      url: `${origin}${t.path}`,
      markdown: t.markdown,
    })),
  };
}
