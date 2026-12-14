// Write tools. Each one runs the admin's own MutationSpec and function (the same validation, rules and
// audit row as the admin screen), with the token's admin as the actor. Every write except add_order_note
// previews first: called without `confirm: true` it runs in a transaction that is rolled back and returns
// what would change. Not here, on purpose: refunds, cancelling orders, deleting anything, staff, settings,
// markets and payment details. Money-moving actions stay in the admin.
import { eq } from "drizzle-orm";
import { z } from "zod";
import { discounts, products, productVariants } from "@/db";
import { saveDiscount, saveDiscountSpec } from "@/lib/admin-data/discounts";
import { UserError } from "@/lib/admin-data/form";
import { addOrderNote, addOrderNoteSpec, ORDER_NOTE_MAX } from "@/lib/admin-data/order-notes";
import {
  endProductSale,
  endProductSaleSpec,
  putProductOnSale,
  putProductOnSaleSpec,
} from "@/lib/catalog/admin";
import { importProduct, ProductFileError } from "@/lib/catalog/import";
import {
  deliverEverythingMutation,
  deliverEverythingSpec,
  shipEverythingMutation,
  shipEverythingSpec,
} from "@/lib/fulfilment/admin";
import { emailShippedShipments } from "@/lib/fulfilment/notify";
import { MAX_STOCK } from "@/lib/inventory";
import {
  adjustStockAction,
  adjustStockSpec,
  countStockAction,
  countStockSpec,
  setHeldBackAction,
  setHeldBackSpec,
} from "@/lib/inventory/admin";
import { SHOP_MARKET_KEYS } from "@/lib/markets";
import { shopModules } from "@/lib/modules/registry";
import {
  setProductLimitsAction,
  setProductLimitsSpec,
  setVariantSellingAction,
  setVariantSellingSpec,
} from "@/lib/selling/admin";
import { change, defineTool, findLocation, findOrder, findProduct, findVariant, PREVIEW_NOTE } from "./tool";
import { bpToPercent } from "./tools-read";

const confirm = z
  .boolean()
  .default(false)
  .describe("false (default): preview only, nothing changes. true: do it. Preview first and show the owner.");

const zMarket = z
  .enum(SHOP_MARKET_KEYS as [string, ...string[]])
  .describe("Market key: " + SHOP_MARKET_KEYS.join(", "));

/** "2026-12-20" (a whole day) or "2026-12-20T18:00", in the shop's time zone. */
const zLocalTime = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/, "Use YYYY-MM-DD or YYYY-MM-DDTHH:mm")
  .describe("Shop-local date (YYYY-MM-DD) or date and time (YYYY-MM-DDTHH:mm)");

const startOf = (v: string | undefined) => (v === undefined ? undefined : v.length === 10 ? `${v}T00:00` : v);
/** A date-only end means "until the end of that day": midnight starting the next day. */
const endOf = (v: string | undefined) =>
  v === undefined
    ? undefined
    : v.length === 10
      ? `${new Date(Date.parse(`${v}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)}T00:00`
      : v;

/** "12.5" from 12.5, without float noise; at most two decimals. */
const percentText = (n: number) => bpToPercent(Math.round(n * 100));

// ---------- Products ----------

const upsertProduct = defineTool({
  name: "upsert_product",
  title: "Add or update a product",
  description:
    "Add a product or update one (matched on slug), exactly as `pnpm product add` does: the same file format (the add-product skill: slug, title, summary, description, category, photos, fields, availability, options, returnRule and returnNote, giftWrap, attributes, faqs, food, downloads, and variants with sku, prices per market in minor units, sale, stock, cost, attributes), the same checks, the stock ledger for stock figures and price history for prices. Variants are matched on SKU; SKUs the file leaves out are kept. Preview first (confirm false) to see what would be created or changed.",
  scope: "catalogue:write",
  permission: "catalogue:write",
  input: z.object({
    product: z.record(z.string(), z.unknown()).describe("The product, in the product file format"),
    confirm,
  }),
  readOnly: false,
  run: async ({ db, principal }, input) => {
    // Stock, and a module's keys (a medicine), need their own scopes (the role is checked step by step in
    // importProduct).
    const variants = Array.isArray(input.product.variants) ? input.product.variants : [];
    const setsStock = variants.some(
      (v) => typeof v === "object" && v !== null && ("stock" in v || "heldBack" in v),
    );
    if (setsStock && !principal.token.scopes.includes("inventory:write")) {
      throw new UserError(
        'Setting stock or held-back units needs a token with the "inventory:write" scope. Leave out "stock" and "heldBack" to keep the figures.',
      );
    }
    for (const m of shopModules()) {
      for (const [key, scope] of Object.entries(m.productFile?.scopes ?? {})) {
        if (key in input.product && !(principal.token.scopes as string[]).includes(scope)) {
          throw new UserError(
            `Changing "${key}" needs a token with the "${scope}" scope. Leave out "${key}" to keep it.`,
          );
        }
      }
    }
    try {
      const report = await importProduct(db, input.product, {
        dryRun: !input.confirm,
        actor: { type: "admin", id: principal.admin.id },
        role: principal.admin.role,
      });
      return input.confirm ? { status: "done", report } : { status: "preview", note: PREVIEW_NOTE, report };
    } catch (err) {
      if (err instanceof ProductFileError) throw new UserError(err.message);
      throw err;
    }
  },
});

const setProductSale = defineTool({
  name: "set_product_sale",
  title: "Put a product on sale",
  description:
    "Take a percentage off every variant of a product in one market, now or between two times (shop time zone). A date-only end runs to the end of that day. Replaces any sale already set there. In EU markets the struck-through price shown is the lowest of the 30 days before (handled by the shop).",
  scope: "catalogue:write",
  permission: "catalogue:write",
  input: z.object({
    product: z.string().trim().min(1).describe("Product slug or id"),
    market: zMarket,
    percent: z.number().min(1).max(90).describe("Percent off, 1 to 90 (e.g. 20 or 12.5)"),
    starts: zLocalTime.optional().describe("When it starts; empty: now"),
    ends: zLocalTime.optional().describe("When it ends; empty: until ended"),
    confirm,
  }),
  readOnly: false,
  run: async (ctx, input) => {
    const p = await findProduct(ctx.db, input.product);
    const out = await change(
      ctx,
      putProductOnSaleSpec,
      putProductOnSale,
      {
        productId: p.id,
        market: input.market,
        percent: percentText(input.percent),
        startsAt: startOf(input.starts),
        endsAt: endOf(input.ends),
      },
      input.confirm,
    );
    return { product: p.slug, ...out };
  },
});

const endProductSaleTool = defineTool({
  name: "end_product_sale",
  title: "End a product's sale",
  description: "Clear the sale (on now or scheduled) on every variant of a product in one market.",
  scope: "catalogue:write",
  permission: "catalogue:write",
  input: z.object({
    product: z.string().trim().min(1).describe("Product slug or id"),
    market: zMarket,
    confirm,
  }),
  readOnly: false,
  run: async (ctx, input) => {
    const p = await findProduct(ctx.db, input.product);
    const out = await change(
      ctx,
      endProductSaleSpec,
      endProductSale,
      { productId: p.id, market: input.market },
      input.confirm,
    );
    return { product: p.slug, ...out };
  },
});

// ---------- Stock ----------

const adjustStock = defineTool({
  name: "adjust_stock",
  title: "Add or remove stock",
  description:
    "Change a variant's stock at a location by a number of units: positive when stock arrives or is found, negative when it is lost or damaged (kind write_off for damage). Needs a short note for the stock ledger. Location: its name or id; empty for the default location. Only for variants whose stock is counted.",
  scope: "inventory:write",
  permission: "inventory:manage",
  input: z.object({
    sku: z.string().trim().min(1).describe("Variant SKU (or id)"),
    location: z.string().trim().optional(),
    delta: z
      .number()
      .int()
      .min(-MAX_STOCK)
      .max(MAX_STOCK)
      .refine((n) => n !== 0, "Not zero"),
    kind: z.enum(["adjustment", "write_off"]).default("adjustment"),
    note: z.string().trim().min(1).max(500),
    confirm,
  }),
  readOnly: false,
  run: async (ctx, input) => {
    const v = await findVariant(ctx.db, input.sku);
    const loc = await findLocation(ctx.db, input.location);
    const out = await change(
      ctx,
      adjustStockSpec,
      adjustStockAction,
      { variantId: v.id, locationId: loc.id, delta: String(input.delta), kind: input.kind, note: input.note },
      input.confirm,
    );
    return { sku: v.sku, location: loc.name, ...out };
  },
});

const setStockCount = defineTool({
  name: "set_stock_count",
  title: "Set a counted stock figure",
  description:
    "Record a stock count: the variant has exactly this many units on hand at the location (the difference goes in the ledger as a count). Location: its name or id; empty for the default location.",
  scope: "inventory:write",
  permission: "inventory:manage",
  input: z.object({
    sku: z.string().trim().min(1).describe("Variant SKU (or id)"),
    location: z.string().trim().optional(),
    counted: z.number().int().min(0).max(MAX_STOCK),
    note: z.string().trim().max(500).optional(),
    confirm,
  }),
  readOnly: false,
  run: async (ctx, input) => {
    const v = await findVariant(ctx.db, input.sku);
    const loc = await findLocation(ctx.db, input.location);
    const out = await change(
      ctx,
      countStockSpec,
      countStockAction,
      { variantId: v.id, locationId: loc.id, counted: String(input.counted), note: input.note },
      input.confirm,
    );
    return { sku: v.sku, location: loc.name, ...out };
  },
});

const holdBackStock = defineTool({
  name: "set_held_back",
  title: "Hold back stock from sale",
  description:
    "Keep a number of units back from sale at a location (safety stock: the shop floor, a damaged-box buffer, gifts). They stay on hand but the website sells only the rest. 0 sells them all again. Not a stock movement; audited. Location: its name or id; empty for the default location. Only for variants whose stock is counted.",
  scope: "inventory:write",
  permission: "inventory:manage",
  input: z.object({
    sku: z.string().trim().min(1).describe("Variant SKU (or id)"),
    location: z.string().trim().optional(),
    heldBack: z.number().int().min(0).max(MAX_STOCK),
    confirm,
  }),
  readOnly: false,
  run: async (ctx, input) => {
    const v = await findVariant(ctx.db, input.sku);
    const loc = await findLocation(ctx.db, input.location);
    const out = await change(
      ctx,
      setHeldBackSpec,
      setHeldBackAction,
      { variantId: v.id, locationId: loc.id, heldBack: String(input.heldBack) },
      input.confirm,
    );
    return { sku: v.sku, location: loc.name, ...out };
  },
});

const optCount = (max: number) => z.number().int().min(1).max(max).nullable().optional();
const str = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

const setSellingLimits = defineTool({
  name: "set_selling_limits",
  title: "Set how much of a variant is sold",
  description:
    "Change what of one variant is offered for sale. Every field is optional: leave it out to keep it, null to clear it. sellLimit: a limited run, sell at most this many counted from when it is set (resetSellLimit true starts counting again from now; raising it keeps the count). maxPerOrder, maxPerCustomer with maxPerCustomerDays: purchase limits (a buyer is matched by account, email or delivery address). backorder: keep selling when out of stock, with backorderExpected as when more is expected ('early March'). lowStockAt: show 'Only N left' from this many (0 never; null the shop's default). Product-wide limits: product instead of sku.",
  scope: "catalogue:write",
  permission: "catalogue:write",
  input: z.object({
    sku: z.string().trim().min(1).optional().describe("Variant SKU (or id), for the variant's settings"),
    product: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Product slug (or id), for limits over all variants"),
    sellLimit: optCount(MAX_STOCK),
    sellLimitName: z.string().trim().max(60).nullable().optional(),
    resetSellLimit: z.boolean().default(false),
    maxPerOrder: optCount(MAX_STOCK),
    maxPerCustomer: optCount(MAX_STOCK),
    maxPerCustomerDays: optCount(3650),
    backorder: z.boolean().optional(),
    backorderExpected: z.string().trim().max(60).nullable().optional(),
    lowStockAt: z.number().int().min(0).max(MAX_STOCK).nullable().optional(),
    confirm,
  }),
  readOnly: false,
  run: async (ctx, input) => {
    const pick = <T>(given: T | undefined, now: T) => (given === undefined ? now : given);
    if (input.product && !input.sku) {
      const p = await findProduct(ctx.db, input.product);
      const [now] = await ctx.db
        .select({
          maxPerOrder: products.maxPerOrder,
          maxPerCustomer: products.maxPerCustomer,
          maxPerCustomerDays: products.maxPerCustomerDays,
        })
        .from(products)
        .where(eq(products.id, p.id));
      const out = await change(
        ctx,
        setProductLimitsSpec,
        setProductLimitsAction,
        {
          productId: p.id,
          maxPerOrder: str(pick(input.maxPerOrder, now?.maxPerOrder ?? null)),
          maxPerCustomer: str(pick(input.maxPerCustomer, now?.maxPerCustomer ?? null)),
          maxPerCustomerDays: str(pick(input.maxPerCustomerDays, now?.maxPerCustomerDays ?? null)),
        },
        input.confirm,
      );
      return { product: p.slug, ...out };
    }
    if (!input.sku)
      throw new UserError("Give a variant's sku, or a product for limits over all its variants");
    const v = await findVariant(ctx.db, input.sku);
    const [now] = await ctx.db.select().from(productVariants).where(eq(productVariants.id, v.id));
    if (!now) throw new UserError(`No variant ${input.sku}`);
    const out = await change(
      ctx,
      setVariantSellingSpec,
      setVariantSellingAction,
      {
        variantId: v.id,
        sellLimit: str(pick(input.sellLimit, now.sellLimit)),
        sellLimitName: pick(input.sellLimitName, now.sellLimitName) ?? "",
        resetSellLimit: input.resetSellLimit ? "true" : "false",
        maxPerOrder: str(pick(input.maxPerOrder, now.maxPerOrder)),
        maxPerCustomer: str(pick(input.maxPerCustomer, now.maxPerCustomer)),
        maxPerCustomerDays: str(pick(input.maxPerCustomerDays, now.maxPerCustomerDays)),
        backorder: pick(input.backorder, now.backorder) ? "true" : "false",
        backorderExpected: pick(input.backorderExpected, now.backorderExpected) ?? "",
        lowStockAt: str(pick(input.lowStockAt, now.lowStockAt)),
      },
      input.confirm,
    );
    return { sku: v.sku, ...out };
  },
});

// ---------- Discounts ----------

const createDiscount = defineTool({
  name: "create_discount",
  title: "Create a discount code",
  description:
    "Create a discount code: a percentage off, a fixed amount off (minor units, in one currency), or free shipping. Optional: markets it works in (default all), first and last day (YYYY-MM-DD, inclusive), minimum subtotal, total and per-customer limits. Codes are 3 to 32 letters, numbers, - or _, stored in capitals.",
  scope: "discounts:write",
  permission: "discounts:write",
  input: z.object({
    code: z.string().trim().min(3).max(32),
    description: z.string().trim().max(300).default(""),
    kind: z.enum(["percent", "fixed", "free_shipping"]),
    percent: z.number().min(0.01).max(100).optional(),
    amountMinor: z.number().int().min(1).optional(),
    currency: z.enum(["EUR", "GBP", "USD"]).optional(),
    minSubtotalMinor: z.number().int().min(0).optional(),
    markets: z.array(zMarket).default([]),
    startsOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    endsOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    maxRedemptions: z.number().int().min(1).optional(),
    perCustomerLimit: z.number().int().min(1).optional(),
    confirm,
  }),
  readOnly: false,
  run: async (ctx, input) => {
    const str = (n: number | undefined) => (n === undefined ? undefined : String(n));
    return change(
      ctx,
      saveDiscountSpec,
      saveDiscount,
      {
        code: input.code,
        description: input.description,
        kind: input.kind,
        percent: input.percent === undefined ? undefined : percentText(input.percent),
        amountMinor: str(input.amountMinor),
        currency: input.currency,
        minSubtotalMinor: str(input.minSubtotalMinor),
        markets: input.markets,
        startsOn: input.startsOn,
        endsOn: input.endsOn,
        maxRedemptions: str(input.maxRedemptions),
        perCustomerLimit: str(input.perCustomerLimit),
        active: "true",
      },
      input.confirm,
    );
  },
});

const disableDiscount = defineTool({
  name: "disable_discount",
  title: "Switch a discount code off",
  description:
    "Switch a discount code off so it can't be used any more (it is kept, with its history; nothing is deleted). Everything else about it stays as it is.",
  scope: "discounts:write",
  permission: "discounts:write",
  input: z.object({ code: z.string().trim().min(1).max(32), confirm }),
  readOnly: false,
  run: async (ctx, input) => {
    const [d] = await ctx.db
      .select()
      .from(discounts)
      .where(eq(discounts.code, input.code.toUpperCase()))
      .limit(1);
    if (!d) throw new UserError(`No discount code ${input.code.toUpperCase()}`);
    if (!d.active) throw new UserError(`${d.code} is already off`);
    const day = (t: Date | null) => (t ? t.toISOString().slice(0, 10) : undefined);
    const str = (n: number | null) => (n === null ? undefined : String(n));
    // The same form the admin's discount screen posts, with every value as it is and `active` off.
    const out = await change(
      ctx,
      saveDiscountSpec,
      saveDiscount,
      {
        id: d.id,
        code: d.code,
        description: d.description,
        kind: d.kind,
        percent: d.percentBp === null ? undefined : bpToPercent(d.percentBp),
        amountMinor: str(d.amountMinor),
        currency: d.currency ?? undefined,
        minSubtotalMinor: str(d.minSubtotalMinor),
        markets: d.markets ?? [],
        startsOn: day(d.startsAt),
        endsOn: day(d.endsAt),
        maxRedemptions: str(d.maxRedemptions),
        perCustomerLimit: str(d.perCustomerLimit),
        active: "false",
      },
      input.confirm,
    );
    return { code: d.code, ...out };
  },
});

// ---------- Orders ----------

const tracking = {
  carrier: z.string().trim().max(60).optional(),
  trackingNumber: z.string().trim().max(80).optional(),
  trackingUrl: z.string().trim().max(500).optional().describe("Must start with https://"),
};

const shipOrder = defineTool({
  name: "ship_order",
  title: "Mark an order shipped",
  description:
    "Mark an order as shipped, with optional carrier and tracking: shipments already being packed leave, and everything still unsent goes in one shipment per stock location (stock comes off there). The order must be processing or partially shipped. Once confirmed, the customer is emailed that it is on its way. A collection order (click and collect; get_order shows fulfilment.method) is instead made ready for collection at its collection point: no carrier or tracking, and the customer is emailed the point's address, opening hours and instructions. Preview first.",
  scope: "orders:write",
  permission: "orders:update",
  input: z.object({ order: z.string().trim().min(1).describe("Order number or id"), ...tracking, confirm }),
  readOnly: false,
  run: async (ctx, input) => {
    const o = await findOrder(ctx.db, input.order);
    const out = await change(
      ctx,
      shipEverythingSpec,
      shipEverythingMutation,
      {
        orderId: o.id,
        carrier: input.carrier,
        trackingNumber: input.trackingNumber,
        trackingUrl: input.trackingUrl,
      },
      input.confirm,
    );
    if (out.status === "done") {
      const emails = await emailShippedShipments(ctx.db, out.result.fulfilmentIds, ctx.sender);
      return { order: o.number, status: "done", shipments: out.result.fulfilmentIds.length, emails };
    }
    return { order: o.number, ...out };
  },
});

const markDelivered = defineTool({
  name: "mark_order_delivered",
  title: "Mark an order delivered",
  description:
    "Mark an order that has been sent in full as delivered, or a collection order that is ready as collected. This completes it and starts the customer's return window.",
  scope: "orders:write",
  permission: "orders:update",
  input: z.object({ order: z.string().trim().min(1).describe("Order number or id"), confirm }),
  readOnly: false,
  run: async (ctx, input) => {
    const o = await findOrder(ctx.db, input.order);
    const out = await change(
      ctx,
      deliverEverythingSpec,
      deliverEverythingMutation,
      { orderId: o.id },
      input.confirm,
    );
    return { order: o.number, ...out };
  },
});

const addOrderNoteTool = defineTool({
  name: "add_order_note",
  title: "Add an internal order note",
  description:
    "Leave an internal note on an order for staff (never shown to the customer). Notes can't be edited or deleted; add another to correct one.",
  scope: "orders:write",
  permission: "orders:update",
  input: z.object({
    order: z.string().trim().min(1).describe("Order number or id"),
    note: z.string().trim().min(1).max(ORDER_NOTE_MAX),
  }),
  readOnly: false,
  run: async (ctx, input) => {
    const o = await findOrder(ctx.db, input.order);
    const out = await change(ctx, addOrderNoteSpec, addOrderNote, { orderId: o.id, body: input.note }, true);
    return { order: o.number, ...out };
  },
});

export const WRITE_TOOLS = [
  upsertProduct,
  setProductSale,
  endProductSaleTool,
  adjustStock,
  setStockCount,
  holdBackStock,
  setSellingLimits,
  createDiscount,
  disableDiscount,
  shipOrder,
  markDelivered,
  addOrderNoteTool,
];
