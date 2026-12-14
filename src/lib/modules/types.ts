// What a module is: a feature a shop can switch off by deleting it (src/modules/<name>/ and its line in
// src/modules/index.ts). Core asks the installed modules through these hooks wherever the feature used to be
// written in. Every hook is optional; a module provides only what it needs. docs/modules.md explains each
// one, where core calls it, and how to write a module.
//
// The rules for a hook: it runs on the server; it decides from what the database says (never the browser);
// a refusal is a plain sentence for the customer or staff; and it never logs personal data.

import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { ComponentType, ReactNode } from "react";
import type { OrderCheck, orderLines, orders, StoreDb, StoreExecutor, StoreTx } from "@/db";
import type { AuditActor } from "@/lib/audit";
import type { AdminRole } from "@/lib/auth/admin/roles";
import type { BuyerIdentity } from "@/lib/buyers/identity";
import type { CartLineView, CartRow } from "@/lib/cart/cart";
import type { LineProblem } from "@/lib/checkout/pricing";
import type { PricedLineInput, Quote, QuoteLine } from "@/lib/checkout/quote";
import type { CheckoutSnapshot } from "@/lib/checkout/start-payment";
import type { JobContext, JobOutcome } from "@/lib/jobs/types";
import type { Market, MarketKey } from "@/lib/markets";
import type { PaymentGateway, RefundInfo } from "@/lib/payments/gateway";
import type {
  CheckoutArgsExtensions,
  CheckoutErrorCodes,
  ModuleDeps,
  PricedCartExtensions,
  ProductExtensions,
  QuoteLineExtensions,
  VariantExtensions,
} from "./extensions";

/** What `pnpm launch:check` reports. */
export type LaunchFinding = { level: "fail" | "warn"; what: string; fix: string };

/** A product as modules see it: its id and the module's own columns (ShopModule.productColumns). */
export type ModuleProduct = { id: string } & ProductExtensions;
/** A variant with the module's own columns (ShopModule.variantColumns). */
export type ModuleVariant = { variantId: string } & VariantExtensions;

/** Features a whole order (its lines) may be refused, each asked about per line. */
export type LineFeature =
  /** Sent as a gift (message, wrap, receipt). */
  | "gift"
  /** Paid with the express wallet buttons (no checkout form). */
  | "express"
  /** A discount code applies to the line. */
  | "discount";

/** Features a product may be refused. */
export type ProductFeature =
  /** Subscribe & save offered (staff can't switch it on; the product page doesn't offer it). */
  | "subscription"
  /** A subscription renewal makes an order (refused: no order, staff told to refund). */
  | "subscription_renewal"
  /** Bought in the same order as a subscription. */
  | "subscription_mix"
  /** Collected at a collection point instead of delivered. */
  | "collection"
  /** Bought with the express wallet buttons on its own page (no checkout form). */
  | "express"
  /** Put in a cart by a shopper's AI assistant (the shopping MCP server's create_cart). */
  | "assistant_cart"
  /**
   * In an admin draft order that staff mark as paid (src/lib/admin-data/drafts.ts): nobody is at a checkout
   * to give the module's answers (a date of birth, health questions), so staff must send a payment link.
   */
  | "staff_paid";

/**
 * Why a product can't be sold or can't use a feature. `code` names the case (an error code, an exception
 * kind); the words are `message`, or else the module's `messages` for the code.
 */
export type Refusal = { code: string; message?: string };

/** A problem with one cart line, before core knows which line it is. */
export type ModuleLineProblem = Omit<LineProblem, "lineId">;

/** A line-like object: a quote line, a priced line, or anything carrying a module's line fields. */
export type ModuleLine = Partial<QuoteLineExtensions>;

/** A module's checkout error, by its kind in CheckoutErrorCodes. */
export type ModuleCheckoutError = {
  [K in keyof CheckoutErrorCodes]: CheckoutErrorCodes[K] extends "fields"
    ? { ok: false; error: K; message: string; fieldErrors: Record<string, string[]> }
    : { ok: false; error: K; message: string };
}[keyof CheckoutErrorCodes];

/** One run of pricing a cart, from ShopModule.pricing. */
export type PricingSession = {
  /**
   * Before the price is looked up: a problem with this line in this market, or null. Every module's runs
   * for every line; the first problem found is the line's.
   */
  beforePrice?(row: CartLineView & ModuleProduct & VariantExtensions): ModuleLineProblem | null;
  /** After the price is known (amountMinor is what one unit costs now). */
  afterPrice?(
    row: CartLineView & ModuleProduct & VariantExtensions,
    price: { amountMinor: number },
  ): ModuleLineProblem | null;
  /** The module's fields for the quote line. */
  lineFields?(row: CartLineView & ModuleProduct & VariantExtensions): Partial<QuoteLineExtensions>;
  /** Over the whole cart once every line is priced (limits, clashes): problems per line. */
  checkCart?(lines: PricedLineInput[], who: BuyerIdentity): Promise<LineProblem[]>;
  /** Extra results for the checkout (PricedCartExtensions). */
  result?(): Partial<PricedCartExtensions>;
};

export type PricingContext = {
  rows: (CartLineView & ModuleProduct & VariantExtensions)[];
  market: Market;
  marketKey: MarketKey;
  now: Date;
};

/** A module's answer at checkout: what to keep in the snapshot, or why the checkout can't go on. */
export type CheckoutStep =
  | { ok: true; snapshot?: Partial<CheckoutSnapshot> }
  | ModuleCheckoutError
  | { ok: false; error: "lines"; message: string; problems: LineProblem[] };

export type CheckoutStepContext = {
  db: StoreDb;
  now: Date;
  quote: Quote;
  /** What pricing found (PricedCartExtensions). */
  priced: Partial<PricedCartExtensions>;
  args: CheckoutArgsExtensions;
  deps: ModuleDeps;
};

/** What a module adds to a new order, inside its transaction (insertOrderFromSnapshot). */
export type OrderPlan = {
  /** Columns of the order row. */
  order?: Partial<typeof orders.$inferInsert>;
  /** Checks the order starts with (orders.checks); a pending one holds the order in awaiting_checks. */
  checks?: OrderCheck[];
  /** Columns of each order line. */
  line?(l: QuoteLine): Partial<typeof orderLines.$inferInsert>;
  /** Once the order is written (same transaction): e.g. remove personal data from the payment's snapshot. */
  written?(tx: StoreTx, ids: { orderId: string; paymentId: string }): Promise<void>;
};

/** A second payment provider a module brings (it takes the payments card payments mustn't). */
export type ModulePaymentProvider = {
  /** payments.provider for its payments, and the webhook path /api/webhooks/payments/<name>. */
  readonly name: string;
  /** Refund a captured payment (its stored reference is `<name>:<id>`). */
  refund(p: {
    reference: string | null;
    amountMinor: number;
    idempotencyKey: string;
    metadata: Record<string, string>;
  }): Promise<RefundInfo>;
  /** Handle a webhook request (check the signature first). */
  webhook(request: Request, deps: { db: StoreDb; gateway: PaymentGateway | null }): Promise<Response>;
};

export type ModuleUi = {
  /** Under the product's price and buy button on its page (a notice, warnings). */
  ProductPanel?: ComponentType<{ product: ModuleProduct; market: Market }>;
  /** Inside the checkout form, after the contact details: the module's own fields. */
  CheckoutFields?: ComponentType<{ quote: Quote; market: Market }>;
  /** Once per page in a market section, after the footer (an entry gate). */
  MarketOverlay?: ComponentType<{ market: Market }>;
  /** In the footer of a market section (a regulator's logo). */
  FooterSlot?: ComponentType<{ market: Market }>;
  /**
   * A row among the optional extras on the admin product page (the component draws an `OptionalRow`).
   * `show` says whether it appears at all: leave it out to always show it, or return false when the shop has
   * the feature switched off and this product has nothing to see or clear.
   */
  AdminProductPanel?: {
    placement: "main" | "aside";
    Component: ComponentType<AdminProductPanelProps>;
    show?: (props: AdminProductPanelProps) => boolean;
  };
  /** A card under the markets on the admin Markets page. */
  AdminMarketsCard?: ComponentType;
  /** A card on the admin order page, after the customer. */
  AdminOrderCard?: ComponentType<AdminOrderCardProps>;
  /** Storefront pages outside the market sections, at /m/<module id>/<path> ("" is /m/<module id>). */
  pages?: Record<string, { Page: ComponentType; metadata?: import("next").Metadata }>;
};

export type AdminProductPanelProps = {
  product: { id: string } & ProductExtensions;
  variants: ({ id: string; sku: string } & VariantExtensions)[];
  role: AdminRole;
  /** May change the catalogue (catalogue:write). */
  canWrite: boolean;
};

export type AdminOrderCardProps = {
  data: NonNullable<Awaited<ReturnType<typeof import("@/lib/admin-data/orders").getOrderAdmin>>>;
  role: AdminRole;
  /** May act on the order (orders:update). */
  canUpdate: boolean;
};

/** An admin section the module adds to the nav, with its pages under /admin/<slug>. */
export type ModuleAdminSection = {
  slug: string;
  title: string;
  permission: string;
  /** Under which section in the sidebar (a core or module slug); default none, a top-level item. */
  parent?: string;
  /** "main" (default), "channels" (Sales channels) or "settings" (a card on the Settings page). */
  area?: "main" | "channels" | "settings";
  /** A lucide icon name in kebab-case ("pill"), shown in the sidebar; unknown names fall back to a tag. */
  icon?: string;
  /** One line shown on the Settings page (settings sections). */
  description?: string;
  /**
   * Whether it is listed in the sidebar and on the Settings page right now (e.g. only while the shop sells
   * what it is for); leave it out to always list it. Unlisted, it still opens by address and in the search.
   */
  listed?: () => boolean;
  /**
   * Its pages: "" is /admin/<slug>, "ingredients" is /admin/<slug>/ingredients, and ":id" matches any one
   * segment (passed as `param`). Loaded only when asked for.
   */
  pages: () => Promise<Record<string, ComponentType<{ param?: string }>>>;
};

export type ShopModule = {
  /** Lower-case, with dashes: the folder name. */
  id: string;
  /** What staff read. */
  name: string;

  /** The words for the module's own codes: an add to the cart refused, a problem with a cart line. */
  messages?: { addLine?: Record<string, string>; lineProblem?: Record<string, string> };

  /**
   * The module's own product and variant columns. Core reads them with the product wherever it sells it
   * (cart, pricing, product pages, feeds) and hands the row to the module's hooks.
   */
  productColumns?: Record<string, AnyPgColumn>;
  variantColumns?: Record<string, AnyPgColumn>;

  /**
   * May this product be sold in this market? Asked on every add to a cart (before its price is looked up)
   * and by pages that show the product. Null: as far as this module goes, yes.
   */
  canSell?(product: ModuleProduct, market: Market): Refusal | null;

  /**
   * May it go in this cart: as a subscription, beside what is already there? Every add runs it (after
   * canSell and the answers to the product's fields; src/lib/cart/cart.ts addLine).
   */
  canAdd?(input: {
    product: ModuleProduct;
    market: Market;
    /** Being added as a subscription. */
    subscription: boolean;
    /** What the cart already holds: each line's product (with module columns) and whether it is a subscription. */
    cart: (ModuleProduct & { subscription: boolean })[];
  }): Refusal | null;

  /** Pricing a cart (src/lib/checkout/pricing.ts): one session per pricing. */
  pricing?(db: StoreExecutor, ctx: PricingContext): Promise<PricingSession>;

  /** A line that can't use this feature: why, for the customer. Pure (quote.ts calls it). */
  lineExclusion?(line: ModuleLine, feature: LineFeature, ctx: { market: MarketKey }): string | null;
  /** A product that can't use this feature. Pure. */
  productExclusion?(product: ModuleProduct, feature: ProductFeature): Refusal | null;

  checkout?: {
    /** Read the module's fields from the posted form (anything malformed reads as unanswered). */
    argsFromForm?(raw: Record<string, unknown>): Partial<CheckoutArgsExtensions>;
    /** After pricing, before payment (src/lib/checkout/start-payment.ts prepareCheckout). */
    prepare?(ctx: CheckoutStepContext): Promise<CheckoutStep>;
    /**
     * The order must be paid another way than by card (Stripe): why, or null. startPayment refuses the card
     * path with it, and the checkout offers the module's payment instead (payment.start).
     */
    cardRefusal?(quote: Quote): Refusal | null;
  };

  /**
   * A payment provider of the module's own, for the orders its cardRefusal keeps off the card. The checkout
   * offers it (label, note) when the provider is set up, and posts `modulePayment=<module id>`.
   */
  payment?: {
    label: string;
    note: string;
    /** True when a provider is set up. */
    available(): boolean;
    /** Price the cart, run every check (the same as Pay) and start a payment at the provider. */
    start(
      deps: { db: StoreDb; baseUrl: string },
      args: {
        cart: CartRow;
        details: import("@/lib/checkout/details").CheckoutDetails;
        marketCode: string;
        customer?: { id: string; emailVerified: boolean } | null;
        fulfilment?: import("@/lib/checkout/fulfilment-choice").FulfilmentChoice | null;
      } & CheckoutArgsExtensions,
    ): Promise<
      | { ok: true; redirectUrl: string }
      | { ok: false; error: string; message: string; fieldErrors?: Record<string, string[]> }
    >;
    /** The configured provider for refunds, webhooks and the payments job, or null. */
    provider(deps?: ModuleDeps): ModulePaymentProvider | null;
    /**
     * The order confirmation page, when the customer comes back from the provider: the state of the order
     * the query names, or null when the query isn't one of this provider's (`?payment=<id>&token=...`).
     */
    confirm?(
      deps: { db: StoreDb; gateway: PaymentGateway | null },
      query: Record<string, string | string[] | undefined>,
    ): Promise<import("@/lib/orders/confirmation").ConfirmationState> | null;
  };

  orders?: {
    /** Inside the new order's transaction (src/lib/orders/create-from-payment.ts). Null: nothing to add. */
    plan?(tx: StoreTx, snap: CheckoutSnapshot, now: Date): Promise<OrderPlan | null>;
    /** After the order has committed and its email is sent (fulfilPayment): e.g. start an outside check. */
    afterCreate?(
      deps: { db: StoreDb; gateway: PaymentGateway | null; now?: Date } & ModuleDeps,
      created: { orderId: string; snapshot: CheckoutSnapshot },
    ): Promise<void>;
    /** Staff names for the module's check kinds (orders.checks). */
    checkLabels?: Record<string, string>;
    /** Check kinds staff may decide by hand from the order page. */
    staffDecides?: readonly string[];
  };

  /** Extra work inside a scheduled job (src/lib/jobs): adds to the job's counts. */
  jobs?: {
    orders?(ctx: JobContext & ModuleDeps, out: JobOutcome): Promise<void>;
    payments?(ctx: JobContext & ModuleDeps, out: JobOutcome): Promise<void>;
  };

  /** What `pnpm launch:check` should say: about the settings, and (with the database) the catalogue. */
  launch?: {
    settings?(): LaunchFinding[];
    catalogue?(db: StoreExecutor): Promise<LaunchFinding[]>;
  };

  /** How the module's products appear to search engines, feeds and assistants (src/lib/discoverability). */
  discoverability?: {
    /** What its products are, in core's sentences about them all: "age-restricted products", "medicines". */
    noun?: string;
    /** What checkout asks for them ("date of birth"), and the check's kind in a word ("age"). */
    checkout?: { what: string; kind: string };
    /** Facts added to the public product (PublicProductFacts): `{ ageRestricted: true }`. */
    publicFacts?(product: ModuleProduct): Partial<import("./extensions").PublicProductFacts>;
    /** A line for the product's llms text, or null. */
    llmsNote?(product: ModuleProduct): string | null;
    /** Why the Google feed leaves it out (null: include it). `settings` is shop.config's googleFeed. */
    googleFeedExclusion?(product: ModuleProduct, googleFeed: Record<string, boolean>): string | null;
  };

  admin?: {
    /** Permissions the module adds, with the roles that hold each. */
    permissions?: Record<string, readonly AdminRole[]>;
    sections?: ModuleAdminSection[];
    /** API token scopes the module adds (the shop's MCP server), with what each lets a token do. */
    apiScopes?: Record<string, { label: string; description: string }>;
  };

  /** The admin catalogue (src/lib/catalog/admin.ts, options-admin.ts). */
  catalogue?: {
    /**
     * After prices change, or a product goes live, inside the change's transaction: throw a UserError to
     * refuse (the change is rolled back).
     */
    checkPrices?(tx: StoreTx, scope: { productId: string } | { variantIds: string[] }): Promise<void>;
  };

  /** Product files (`pnpm product add`, upsert_product): extra keys the module reads and applies. */
  productFile?: ProductFileHooks;
  /**
   * src/db/seed.ts: write the module's own details of a seeded product (its keys as the seed file has them,
   * in the product file's format). Straight to the database, like the rest of the seed: no audit.
   */
  seedProduct?(tx: StoreTx, productId: string, product: Record<string, unknown>): Promise<void>;

  /** React parts, loaded only when a page needs them (so scripts and jobs never load React). */
  ui?: () => Promise<ModuleUi>;
};

/** A module's part of the product file format (src/lib/catalog/import.ts, `pnpm product add`, upsert_product). */
export type ProductFileHooks = {
  /** Extra keys on the product, as zod schemas (each optional: left out keeps what is there). */
  product?: Record<string, import("zod").ZodType>;
  /** Extra keys on each variant. */
  variant?: Record<string, import("zod").ZodType>;
  /** The admin permission a key needs (beyond catalogue:write), checked before anything is saved. */
  permissions?: Record<string, string>;
  /** The API token scope a key needs when sent through the shop's MCP server (upsert_product). */
  scopes?: Record<string, string>;
  /** Apply the variant keys once the variant is saved, before its prices. */
  applyVariant?(
    ctx: ProductFileContext,
    variant: {
      variantId: string;
      sku: string;
      data: Record<string, unknown>;
      /** The variant as it was (null: new). */
      before: Record<string, unknown> | null;
    },
  ): Promise<void>;
  /** Apply the product keys once the product, its variants and subscribe & save are saved. */
  applyProduct?(
    ctx: ProductFileContext,
    product: { productId: string; data: Record<string, unknown>; row: Record<string, unknown> },
  ): Promise<void>;
};

export type ProductFileContext = {
  tx: StoreTx;
  actor: AuditActor;
  /**
   * Run an admin MutationSpec as the importer: its validation, the role check and the audit row, exactly
   * as each of core's steps. `what` names the step in an error.
   */
  apply<S extends import("zod").ZodType, R>(
    what: string,
    spec: import("@/lib/auth/admin/mutations").MutationSpec<S>,
    raw: Record<string, string | string[] | undefined>,
    fn: (ctx: {
      tx: StoreTx;
      input: import("zod").output<S>;
    }) => Promise<import("@/lib/auth/admin/mutations").MutationOutcome<R>>,
  ): Promise<R>;
  /** Refuse the file with this message (nothing is saved). */
  fail(message: string): never;
};

export type { ModuleDeps, ReactNode };
