// The shopping MCP server's tools (docs/mcp.md, "For shoppers' AI assistants"). Each one calls the same lib
// functions as the storefront: the catalogue (src/lib/catalog, prices through getEffectivePrices), the cart
// (addLine with every check it runs), checkout pricing, delivery dates and collection points. No business
// logic of their own, and nothing private: no customer, cart or order data, no stock counts, no cost.
//
// Every tool but create_cart only reads. create_cart makes a new guest cart, never reads an existing one,
// and returns a checkout link the customer opens to give their details and pay (src/lib/cart/link.ts).

import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { products, productVariants, type StoreDb, type StoreExecutor } from "@/db";
import { addLine, addLineMessage, createCart } from "@/lib/cart/cart";
import { MAX_QUANTITY } from "@/lib/cart/limits";
import { CART_LINK_HOURS, createCartLink } from "@/lib/cart/link";
import { getShopProduct, listShopProducts } from "@/lib/catalog";
import { AVAILABILITIES } from "@/lib/catalog/availability";
import { checkoutAvailability, MAX_CART_LINES } from "@/lib/checkout/config";
import { checkField } from "@/lib/checkout/field-rules";
import { dueView } from "@/lib/checkout/fulfilment-options";
import { lineProblemMessage, listShippingOptions, priceCart } from "@/lib/checkout/pricing";
import type { ShippingOption } from "@/lib/checkout/quote";
import { listCollectionPoints } from "@/lib/collection/points";
import { shopPolicies } from "@/lib/discoverability/public-api";
import { publicMoney } from "@/lib/discoverability/public-product";
import { DEFAULT_MARKET, getMarket, MARKET_CODES, MARKETS, type Market, marketPath } from "@/lib/markets";
import { listInWords, moduleProductNouns } from "@/lib/modules/discoverability";
import { productExcluded } from "@/lib/modules/exclusions";
import { isCurrency, parseDecimal } from "@/lib/money";
import { dueOptions } from "@/lib/scheduling/data";
import { isRateLimited, RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { rateLimitSubject } from "@/lib/security/request";
import { sellLimits } from "@/lib/selling/data";
import { sellableNow } from "@/lib/selling/rules";
import { getSubscribeOffer } from "@/lib/subscriptions/settings";
import { assistantRefusal, merchantProvided, productDetail, productSummary } from "./views";

export type ShoppingContext = {
  db: StoreDb;
  /** The shop's public address, for links. */
  origin: string;
  /** The caller's IP (null when unknown): carts are limited per IP. */
  ip: string | null;
  now?: Date;
};

export type ShoppingTool<S extends z.ZodObject = z.ZodObject> = {
  name: string;
  title: string;
  description: string;
  input: S;
  readOnly: boolean;
  run: (ctx: ShoppingContext, input: z.output<S>) => Promise<unknown>;
};

const defineTool = <S extends z.ZodObject>(t: ShoppingTool<S>) => t;

/** A message for the assistant (and through it the customer): returned as a tool error, nothing else. */
export class ShoppingError extends Error {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ShoppingError";
  }
}

/** Most products search_products reads before filtering by price and paging (a small shop's catalogue). */
export const SEARCH_SCAN_LIMIT = 500;
export const MAX_PAGE_SIZE = 50;

const marketArg = z
  .enum(MARKET_CODES as [string, ...string[]])
  .optional()
  .describe(
    `The shop's market (country storefront): ${MARKET_CODES.map((c) => `${c} = ${MARKETS[c].name}, ${MARKETS[c].currency}`).join("; ")}. Default ${DEFAULT_MARKET}. Prices, availability and delivery depend on it.`,
  );

const slugArg = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]{1,200}$/, "A product slug: lower-case letters, digits and hyphens")
  .describe("The product's slug, from search_products.");

const skuArg = z.string().trim().min(1).max(64).describe("The variant's SKU, from get_product.");

const priceArg = z
  .union([
    z.number().nonnegative().max(10_000_000),
    z
      .string()
      .trim()
      .regex(/^\d{1,8}(\.\d{1,2})?$/),
  ])
  .optional();

const marketOf = (code: string | undefined): Market => getMarket(code ?? DEFAULT_MARKET)!;

function minorOf(value: number | string | undefined, m: Market): number | null {
  if (value === undefined) return null;
  if (!isCurrency(m.currency)) return null;
  const text = typeof value === "number" ? value.toFixed(2) : value;
  return parseDecimal(text, m.currency).amountMinor;
}

const marketInfo = (m: Market) => ({
  code: m.code,
  name: m.name,
  currency: m.currency,
  taxIncluded: m.taxInclusive,
  deliversTo: [...m.shipTo],
});

/** A delivery method as the public API shows it (src/lib/discoverability/public-api.ts). */
const deliveryMethod = (m: Market) => (o: ShippingOption) => ({
  // The method's name is the shop's own text.
  ...merchantProvided({ method: o.method }),
  price: publicMoney(o.amountMinor, m),
  freeOver: o.freeOverMinor === null ? null : publicMoney(o.freeOverMinor, m),
  minDays: o.minDays,
  maxDays: o.maxDays,
});

async function takingOrders(db: StoreExecutor, m: Market) {
  const avail = await checkoutAvailability(db, m.code);
  return avail.open;
}

// ---------------------------------------------------------------------------------------------------------

const searchProducts = defineTool({
  name: "search_products",
  title: "Search products",
  description:
    "Search the shop's products in a market by words (matched in the name, summary, description, details and questions), category, price range and availability. Returns a page of products with prices, availability and links; call get_product for one in full.",
  readOnly: true,
  input: z.object({
    market: marketArg,
    query: z.string().trim().max(100).optional().describe("Words to look for. Every word must match."),
    category: z.string().trim().max(60).optional().describe("Only this category (as products show it)."),
    availability: z
      .enum(AVAILABILITIES)
      .optional()
      .describe("available (on sale now), preorder or coming_soon."),
    min_price: priceArg.describe("Lowest price, in the market's currency (e.g. 20 or 19.99)."),
    max_price: priceArg.describe("Highest price, in the market's currency."),
    page: z.number().int().min(1).max(100).default(1),
    per_page: z.number().int().min(1).max(MAX_PAGE_SIZE).default(10),
  }),
  async run(ctx, input) {
    const m = marketOf(input.market);
    const min = minorOf(input.min_price, m);
    const max = minorOf(input.max_price, m);
    const rows = await listShopProducts(ctx.db, m, {
      search: input.query || undefined,
      searchDetails: true,
      category: input.category || undefined,
      availability: input.availability,
      listedOnly: true,
      limit: SEARCH_SCAN_LIMIT,
    });
    // A product matches a price range when one of its variants sold here does.
    const inRange = rows.filter(
      (p) =>
        (min === null && max === null) ||
        p.variants.some(
          (v) => (min === null || v.priceMinor >= min) && (max === null || v.priceMinor <= max),
        ),
    );
    const start = (input.page - 1) * input.per_page;
    const page = inRange.slice(start, start + input.per_page);
    return {
      market: marketInfo(m),
      takingOrders: await takingOrders(ctx.db, m),
      total: inRange.length,
      page: input.page,
      perPage: input.per_page,
      hasMore: start + input.per_page < inRange.length,
      products: page.map((p) => productSummary(p, m, ctx.origin)),
    };
  },
});

const getProduct = defineTool({
  name: "get_product",
  title: "Get a product",
  description:
    "One product in full in a market: its variants (SKU, options, price, sale and was-price, availability, limits), details, food information and allergens, questions and answers, what the customer fills in (personalisation), return rule, delivery options and links.",
  readOnly: true,
  input: z.object({ market: marketArg, slug: slugArg }),
  async run(ctx, input) {
    const m = marketOf(input.market);
    const p = await getShopProduct(ctx.db, m, input.slug);
    if (!p) throw new ShoppingError(`No product ${input.slug} in ${m.name}. Use search_products to find it.`);
    const [offer, delivery, points] = await Promise.all([
      getSubscribeOffer(ctx.db, p.id),
      listShippingOptions(ctx.db, m.key, m.currency),
      listCollectionPoints(ctx.db, m),
    ]);
    // A module's products (age-restricted goods, medicines) are never collected (src/lib/checkout/pricing.ts).
    const collectable = productExcluded(p, "collection") === null;
    return {
      market: marketInfo(m),
      takingOrders: await takingOrders(ctx.db, m),
      product: productDetail(p, m, ctx.origin, { subscribeOnWebsite: offer !== null }),
      delivery: {
        methods: delivery.map(deliveryMethod(m)),
        clickAndCollect: collectable && points.length > 0,
        more: "Call get_delivery_options for collection points and delivery dates.",
      },
    };
  },
});

const compareProducts = defineTool({
  name: "compare_products",
  title: "Compare products",
  description:
    "Compare 2 to 5 products side by side in a market: price, sale, availability, return rule and each detail (material, size, ...) in one table.",
  readOnly: true,
  input: z.object({
    market: marketArg,
    slugs: z.array(slugArg).min(2).max(5).describe("2 to 5 product slugs."),
  }),
  async run(ctx, input) {
    const m = marketOf(input.market);
    const slugs = [...new Set(input.slugs)];
    const found = await listShopProducts(ctx.db, m, { slugs });
    const bySlug = new Map(found.map((p) => [p.slug, p]));
    const list = slugs.flatMap((s) => (bySlug.has(s) ? [bySlug.get(s)!] : []));
    const labels = [...new Set(list.flatMap((p) => p.attributes.map((a) => a.label)))];
    return {
      market: marketInfo(m),
      notFound: slugs.filter((s) => !bySlug.has(s)),
      products: list.map((p) => {
        const s = productSummary(p, m, ctx.origin);
        return {
          slug: s.slug,
          url: s.url,
          price: s.price,
          priceFrom: s.priceFrom,
          wasPrice: s.wasPrice,
          onSale: s.onSale,
          availability: s.availability,
          canBuyNow: s.canBuyNow,
          variants: p.variants.length,
          returnable: p.returnRule === "standard",
          ageRestricted: s.ageRestricted,
          medicine: s.medicine,
          ...merchantProvided({
            title: p.title,
            summary: p.summary,
            allergens: p.food ? { contains: p.food.contains, mayContain: p.food.mayContain } : null,
          }),
        };
      }),
      // One row per detail, one value per product (in the order above; null where a product has none).
      ...merchantProvided({
        details: labels.map((label) => ({
          label,
          values: list.map((p) => {
            const a = p.attributes.find((x) => x.label === label);
            return a ? `${a.value}${a.unit ? ` ${a.unit}` : ""}` : null;
          }),
        })),
      }),
    };
  },
});

const checkAvailability = defineTool({
  name: "check_availability",
  title: "Check availability",
  description:
    'Whether a quantity of one variant (by SKU) can be bought in a market right now, and the limits that apply (most per order, per customer). Says only yes or no about stock, never how many are in stock, unless the shop itself shows an "Only N left" note.',
  readOnly: true,
  input: z.object({
    market: marketArg,
    sku: skuArg,
    quantity: z.number().int().min(1).max(999).default(1),
  }),
  async run(ctx, input) {
    const m = marketOf(input.market);
    const p = await productForSku(ctx.db, m, input.sku);
    const v = p?.variants.find((x) => x.sku.toLowerCase() === input.sku.toLowerCase());
    if (!p || !v) throw new ShoppingError(`No variant ${input.sku} for sale in ${m.name}.`);
    const open = await takingOrders(ctx.db, m);
    const refusal = assistantRefusal(p);
    // How many can be bought now: the same caps the cart applies (stock unless it keeps selling, a limited
    // run, the most per order and the cart's own most per line). Only yes or no leaves this function.
    const [row] = await ctx.db
      .select({ stock: productVariants.stock, backorder: productVariants.backorder })
      .from(productVariants)
      .where(eq(productVariants.id, v.id))
      .limit(1);
    const left = (await sellLimits(ctx.db, [v.id])).get(v.id)?.left ?? null;
    const cap = sellableNow({
      stock: row?.stock ?? null,
      backorder: row?.backorder ?? false,
      limitLeft: left,
    });
    const maxPerOrder = Math.min(v.maxPerOrder ?? MAX_QUANTITY, MAX_QUANTITY);
    let available = open && v.available;
    let message: string;
    if (!open) message = `The shop isn't taking orders in ${m.name} at the moment.`;
    else if (!v.available)
      message =
        p.availability === "coming_soon"
          ? "Not on sale yet."
          : !v.inStock
            ? "Sold out."
            : `The shop can't sell this in ${m.name}.`;
    else if (input.quantity > maxPerOrder) {
      available = false;
      message = `At most ${maxPerOrder} per order.`;
    } else if (cap !== null && input.quantity > cap) {
      available = false;
      message =
        v.stockToShow !== null && v.stockToShow > 0
          ? `Not that many: only ${v.stockToShow} left.`
          : "Not that many are available right now. Try a smaller quantity.";
    } else
      message =
        p.availability === "preorder"
          ? "Yes, as a pre-order: paid now, sent when it is ready."
          : v.backorder
            ? "Yes, on back order: it will be sent when it is back in stock."
            : "Yes.";
    return {
      market: marketInfo(m),
      sku: v.sku,
      quantity: input.quantity,
      available,
      message,
      maxPerOrder,
      preorder: p.availability === "preorder",
      backorder: v.backorder,
      onlyLeft: v.stockToShow !== null && v.stockToShow > 0 ? `Only ${v.stockToShow} left` : null,
      assistantCanAddToCart: refusal === null,
      assistantCartNote: refusal,
      ...merchantProvided({
        title: p.title,
        variant: v.label || null,
        limitPerCustomer: v.limitPerCustomer,
        expected: p.expected,
        backorderExpected: v.backorderExpected,
      }),
      note: v.limitPerCustomer
        ? "Limits per customer are checked at checkout, against the customer's earlier orders."
        : undefined,
    };
  },
});

/** The storefront product a SKU belongs to, in a market (null when it isn't sold there). */
async function productForSku(db: StoreExecutor, m: Market, sku: string) {
  const [row] = await db
    .select({ slug: products.slug })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(productVariants.sku, sku.trim()), eq(products.status, "live")))
    .limit(1);
  return row ? getShopProduct(db, m, row.slug) : null;
}

const DATES_SHOWN = 5;

const getDeliveryOptions = defineTool({
  name: "get_delivery_options",
  title: "Delivery options",
  description:
    "How a market's orders arrive: delivery methods with prices, free-delivery threshold and typical days; click-and-collect points with their fee, hours and when an order is ready; and, when the shop offers delivery or collection dates, the earliest dates open now.",
  readOnly: true,
  input: z.object({
    market: marketArg,
    country: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/)
      .optional()
      .describe("The delivery country (ISO 3166-1 alpha-2, e.g. IE, GB, DE)."),
    postcode: z.string().trim().max(16).optional().describe("The delivery postcode or ZIP code, if known."),
  }),
  async run(ctx, input) {
    const m = marketOf(input.market);
    const country = input.country ?? m.shipTo[0] ?? m.key;
    if (!m.shipTo.includes(country)) {
      const others = MARKET_CODES.filter((c) => MARKETS[c].shipTo.includes(country));
      return {
        market: marketInfo(m),
        delivers: false,
        message: `${m.name} doesn't deliver to ${country}.${others.length > 0 ? ` Try the market ${others.join(" or ")}.` : " The shop doesn't deliver there."}`,
      };
    }
    const postcodeProblem = input.postcode ? checkField(m.key, "postalCode", input.postcode) : null;
    const now = ctx.now ?? new Date();
    const [open, methods, points, deliveryDates] = await Promise.all([
      takingOrders(ctx.db, m),
      listShippingOptions(ctx.db, m.key, m.currency),
      listCollectionPoints(ctx.db, m),
      dueOptions(ctx.db, { market: m.key, method: "delivery", lines: [], now }),
    ]);
    const dates = (d: Awaited<typeof deliveryDates>) => {
      const view = dueView(d, m.locale);
      return view.choice === "off"
        ? null
        : {
            choice: view.choice,
            earliest: view.dates.slice(0, DATES_SHOWN).map((x) => ({
              date: x.date,
              label: x.label,
              slots: x.slots.map((s) => s.label),
            })),
          };
    };
    const collection = [];
    for (const p of points) {
      const due = await dueOptions(ctx.db, {
        market: m.key,
        method: "collection",
        lines: [],
        now,
        leadHours: p.readyHours,
      });
      collection.push({
        fee: publicMoney(p.feeMinor, m),
        readyHours: p.readyHours,
        country: p.country,
        dates: dates(due),
        ...merchantProvided({
          name: p.name,
          address: p.addressLines,
          hours: p.hours,
          instructions: p.instructions,
        }),
      });
    }
    return {
      market: marketInfo(m),
      delivers: true,
      country,
      takingOrders: open,
      postcode: input.postcode
        ? postcodeProblem
          ? { ok: false, message: postcodeProblem }
          : { ok: true, message: `Delivery prices are the same everywhere in ${country}.` }
        : undefined,
      delivery: methods.map(deliveryMethod(m)),
      deliveryDates: dates(deliveryDates),
      collection,
      notes: [
        `Collection isn't offered for ${listInWords([...moduleProductNouns(), "subscriptions"], "or")}.`,
        "Products made to order can need more notice, and pre-orders have no date: checkout shows the dates for the actual cart.",
      ],
    };
  },
});

const getPolicies = defineTool({
  name: "get_policies",
  title: "Shop policies",
  description:
    "Who the seller is and the shop's returns, delivery, terms and privacy policies in a market: a summary with a link to each page, and the full text with include_text.",
  readOnly: true,
  input: z.object({
    market: marketArg,
    include_text: z.boolean().default(false).describe("Also return each policy page's full text (Markdown)."),
  }),
  async run(ctx, input) {
    const m = marketOf(input.market);
    const p = await shopPolicies(ctx.db, m, ctx.origin);
    return {
      market: { ...marketInfo(m), takingOrders: p.market.takingOrders },
      returns: p.returns,
      policies: p.policies.map((x) => ({
        slug: x.slug,
        url: x.url,
        ...merchantProvided({
          title: x.title,
          summary: x.description,
          ...(input.include_text ? { text: x.markdown } : {}),
        }),
      })),
      ...merchantProvided({ seller: p.seller }),
    };
  },
});

// ---------------------------------------------------------------------------------------------------------

const cartItem = z.object({
  sku: skuArg,
  quantity: z.number().int().min(1).max(MAX_QUANTITY).default(1),
  answers: z
    .record(z.string().max(40), z.string().max(500))
    .optional()
    .describe(
      "The customer's answers to the product's customerFields, by field key (dates as YYYY-MM-DD, a select as one of its choices).",
    ),
});

/** Rolls the cart back with what went wrong for each item. */
class CartRefused extends Error {
  constructor(
    readonly problems: { sku: string; message: string; merchant_provided?: { fields: unknown } }[],
  ) {
    super("cart refused");
  }
}

const createCartTool = defineTool({
  name: "create_cart",
  title: "Make a cart",
  description: `Put products in a new cart for the customer and get a checkout link for them. Each item is checked like the website's Add to cart (availability, stock, limits, personalisation answers). The customer opens the link (it works for ${CART_LINK_HOURS} hours), reviews the cart, gives their own details and pays: you never pay, and never see their details. Age-restricted products and medicines can't be added here: the customer adds those themselves on the website.`,
  readOnly: false,
  input: z.object({
    market: marketArg,
    items: z
      .array(cartItem)
      .min(1)
      .max(Math.min(10, MAX_CART_LINES))
      .describe("1 to 10 items: SKU, quantity and answers."),
  }),
  async run(ctx, input) {
    const m = marketOf(input.market);
    if (!(await takingOrders(ctx.db, m)))
      throw new ShoppingError(`The shop isn't taking orders in ${m.name} at the moment.`);

    // Carts strangers can make are limited per address and in total. The shop-wide ceiling counts only
    // carts actually made (below), so refused attempts can't use it up for everyone; it is best effort.
    const perIp = await rateLimit(ctx.db, {
      key: `shop-mcp:carts:ip:${rateLimitSubject(ctx.ip)}`,
      ...RATE_LIMITS.shoppingMcpCartsPerIp,
    });
    const totalRule = { key: "shop-mcp:carts:all", ...RATE_LIMITS.shoppingMcpCartsTotal };
    if (!perIp.ok || (await isRateLimited(ctx.db, totalRule)))
      throw new ShoppingError(
        "Too many carts have been made through assistants just now. The customer can add the items on the website instead, or try again later.",
      );

    // Refuse what an assistant may never add, before anything is made.
    const resolved: { item: z.output<typeof cartItem>; slug: string; sku: string }[] = [];
    const refused: { sku: string; message: string }[] = [];
    for (const item of input.items) {
      const p = await productForSku(ctx.db, m, item.sku);
      const v = p?.variants.find((x) => x.sku.toLowerCase() === item.sku.toLowerCase());
      if (!p || !v) {
        refused.push({ sku: item.sku, message: `No variant ${item.sku} for sale in ${m.name}.` });
        continue;
      }
      const why = assistantRefusal(p);
      if (why) {
        refused.push({
          sku: v.sku,
          message: `${why} Its page: ${ctx.origin}${marketPath(m.code, `/p/${p.slug}`)}`,
        });
        continue;
      }
      resolved.push({ item, slug: p.slug, sku: v.sku });
    }
    if (refused.length > 0)
      throw new ShoppingError(
        "Nothing was put in a cart: some items can't be added by an assistant.",
        refused,
      );

    try {
      const made = await ctx.db.transaction(async (tx) => {
        const { cart } = await createCart(tx, { country: m.key, currency: m.currency, customerId: null });
        const problems: { sku: string; message: string; merchant_provided?: { fields: unknown } }[] = [];
        for (const r of resolved) {
          const added = await addLine(tx, cart, {
            productSlug: r.slug,
            sku: r.sku,
            quantity: r.item.quantity,
            answers: r.item.answers ?? {},
            subscription: null,
            customerId: null,
          });
          if (!added.ok)
            problems.push({
              sku: r.sku,
              message:
                added.error === "fields_invalid"
                  ? "Some answers are missing or not valid: see merchant_provided.fields, and the product's customerFields."
                  : addLineMessage(added),
              // The errors quote the product's field labels: the shop's own text.
              ...(added.fieldErrors ? merchantProvided({ fields: added.fieldErrors }) : {}),
            });
        }
        if (problems.length > 0) throw new CartRefused(problems);
        const priced = await priceCart(tx, cart, { now: ctx.now });
        if (!priced.ok) {
          const lineProblems = priced.reason === "lines" ? priced.problems : [];
          throw new CartRefused(
            lineProblems.length > 0
              ? lineProblems.map((lp) => ({ sku: "", message: lineProblemMessage(lp) }))
              : [{ sku: "", message: "This cart can't be checked out." }],
          );
        }
        const link = await createCartLink(tx, cart.id, ctx.now);
        const q = priced.quote;
        return {
          checkoutUrl: `${ctx.origin}${marketPath(m.code, `/cart/open/${link.token}`)}`,
          linkExpiresAt: link.expiresAt.toISOString(),
          instructions: `Give the customer this link. Opening it shows the cart at checkout, where they give their details, choose delivery and pay. It works for ${CART_LINK_HOURS} hours and only in one browser at a time; once they change the cart or start checkout it stops working for anyone else.`,
          market: marketInfo(m),
          cart: {
            lines: q.lines.map((l) => ({
              sku: l.sku,
              quantity: l.quantity,
              unitPrice: publicMoney(l.unitPriceMinor, m),
              wasPrice: l.compareAtMinor === null ? null : publicMoney(l.compareAtMinor, m),
              lineTotal: publicMoney(l.lineSubtotalMinor, m),
              preorder: l.preorder,
              ...merchantProvided({ title: l.title, variant: l.variantTitle || null, expected: l.expected }),
            })),
            subtotal: publicMoney(q.subtotalMinor, m),
            saleSavings: q.saleSavingsMinor > 0 ? publicMoney(q.saleSavingsMinor, m) : null,
            taxIncluded: m.taxInclusive,
            note: "Delivery, any discount code and tax (where prices exclude it) are worked out at checkout.",
          },
        };
      });
      await rateLimit(ctx.db, totalRule);
      return made;
    } catch (err) {
      if (err instanceof CartRefused)
        throw new ShoppingError("Nothing was put in a cart: some items couldn't be added.", err.problems);
      throw err;
    }
  },
});

export const SHOPPING_TOOLS: readonly ShoppingTool[] = [
  searchProducts,
  getProduct,
  compareProducts,
  checkAvailability,
  getDeliveryOptions,
  getPolicies,
  createCartTool,
] as unknown as ShoppingTool[];
