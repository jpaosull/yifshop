// The age-restricted module: alcohol, tobacco and nicotine (docs/restricted-products.md). Off everywhere
// until shop.config.ts `restricted` switches a category on for a market. Delete this folder and its line in
// src/modules/index.ts to take it out of the shop (docs/modules.md).
//
// What it does, through core's hooks (src/lib/modules/types.ts):
// - where a product may be sold, and its minimum age per market; never on a subscription or beside one;
// - minimum unit pricing for alcohol where a market has it;
// - the date of birth and declaration at checkout, kept on the order;
// - its own payment provider (never Stripe), with refunds, webhooks and the payments job's safety net;
// - an age check on each order (a provider when one is set up, otherwise the declaration);
// - no gifts, express checkout, collection, discount codes (where the shop says) or assistant carts.
import "./extensions";
import type { OrderCheck } from "@/db";
import { orders, products, productVariants } from "@/db";
import type { ModuleProduct, ShopModule } from "@/lib/modules/types";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import { env } from "@/lib/security/env";
import { assertAlcoholPricesAllowed } from "./admin";
import { shopToday } from "./age";
import { getAgeVerificationProvider } from "./age-verification/registry";
import { runAgeChecks } from "./age-verification/run";
import { ageAnswerFromForm, checkAgeAnswer, declarationText } from "./checkout";
import { dropSnapshotBirthDate, eraseBirthDates } from "./erase";
import { alcoholDetailsLaunchFindings, restrictedLaunchFindings } from "./launch";
import { hasRestricted, orderMinimumAge } from "./lines";
import { restrictedRulesForKey } from "./markets";
import { lookupRestrictedConfirmation, startRestrictedPayment } from "./payments/checkout";
import { reconcileRestricted } from "./payments/reconcile";
import { getRestrictedPaymentProvider } from "./payments/registry";
import { providerPaymentId } from "./payments/types";
import { handleRestrictedWebhook } from "./payments/webhook";
import { restrictedProductFile } from "./product-file";
import {
  alcoholDetailsMissing,
  alcoholMinimumPriceMinor,
  discountExcluded,
  productMinimumAge,
  restrictedSaleCheck,
} from "./rules";

/** Why the card (Stripe) path refuses an order with restricted items. */
export const RESTRICTED_CARD_MESSAGE =
  "Some items in your cart can't be paid for by card here. Please choose another way to pay";

/** The product's restriction as the rules read it (a missing column reads as none). */
const restrictionOf = (p: ModuleProduct) => ({ restricted: p.restricted ?? null, minAge: p.minAge ?? null });
const isRestricted = (p: { restricted?: unknown }) => !!p.restricted;
/** Anything with an age: restricted, or a product's own minimum age. */
const hasAge = (p: ModuleProduct) => isRestricted(p) || (p.minAge ?? null) !== null;

export const ageRestrictedModule: ShopModule = {
  id: "age-restricted",
  name: "Age-restricted products",

  messages: {
    addLine: {
      restricted_here: "Sorry, we can't sell that in this country",
      restricted_subscription:
        "Age-restricted items can't be subscribed to or bought in the same order as a subscription",
    },
    lineProblem: {
      restricted_here: "We can't sell this in this country. Please remove it",
      restricted_subscription:
        "Age-restricted items can't be bought with a subscription. Please remove one of them",
      below_minimum_price: "This can't be sold at this price here. Please remove it",
    },
  },

  productColumns: { restricted: products.restricted, minAge: products.minAge },
  variantColumns: { volumeMl: productVariants.volumeMl, abvBp: productVariants.abvBp },

  canSell(product, market) {
    return restrictedSaleCheck(market, restrictionOf(product)).ok ? null : { code: "restricted_here" };
  },

  canAdd({ product, subscription, cart }) {
    // Subscriptions renew through Stripe Billing, which doesn't take restricted goods; nor can the two share
    // an order (it would be paid with another provider).
    if (subscription && isRestricted(product)) return { code: "restricted_subscription" };
    const mixes = isRestricted(product)
      ? cart.some((l) => l.subscription)
      : subscription && cart.some(isRestricted);
    return mixes ? { code: "restricted_subscription" } : null;
  },

  async pricing(_db, { rows, market, marketKey }) {
    const mixes = rows.some(isRestricted) && rows.some((r) => r.subscription);
    return {
      beforePrice(row) {
        // Re-checked on every pricing, whatever the cart page showed.
        if (!restrictedSaleCheck(market, restrictionOf(row)).ok) return { reason: "restricted_here" };
        if (isRestricted(row) && mixes) return { reason: "restricted_subscription" };
        return null;
      },
      afterPrice(row, price) {
        // Minimum unit pricing (Ireland): without a volume and strength there is no floor to check against,
        // so the variant isn't sold there. The admin refuses such prices; this catches any that got through.
        const alcohol = { ...restrictionOf(row), volumeMl: row.volumeMl ?? null, abvBp: row.abvBp ?? null };
        if (alcoholDetailsMissing(marketKey, alcohol)) return { reason: "restricted_here" };
        const floor = alcoholMinimumPriceMinor(marketKey, alcohol);
        if (floor !== null && price.amountMinor < floor) return { reason: "below_minimum_price" };
        return null;
      },
      lineFields(row) {
        return {
          restricted: row.restricted ?? null,
          minimumAge: productMinimumAge(market, restrictionOf(row)),
        };
      },
    };
  },

  lineExclusion(line, feature, { market }) {
    if (feature === "gift") return isRestricted(line) ? "Age-restricted items can't be sent as a gift" : null;
    if (feature === "express")
      return isRestricted(line) ? "Age-restricted items need the checkout, to confirm your age" : null;
    // Discount codes leave a category alone when the shop says so, and alcohol wherever a minimum unit price
    // applies (a discount could take it under the floor).
    const category = line.restricted ?? null;
    if (discountExcluded(category)) return "Discount codes don't apply to this item";
    if (category === "alcohol" && restrictedRulesForKey(market)?.alcoholMinimumPrice)
      return "Discount codes don't apply to alcohol here";
    return null;
  },

  productExclusion(product, feature) {
    switch (feature) {
      case "subscription":
        // Renewals run on Stripe Billing, which doesn't take alcohol, tobacco or nicotine.
        return isRestricted(product)
          ? {
              code: "restricted_subscription",
              message: "Age-restricted products can't be sold by subscription",
            }
          : null;
      case "express":
        return isRestricted(product)
          ? {
              code: "restricted_express",
              message: "Age-restricted items need the checkout, to confirm your age",
            }
          : null;
      case "collection":
        // The age check assumes a delivery (the person receiving the parcel is checked too).
        return isRestricted(product)
          ? { code: "restricted_collection", message: "Age-restricted products can't be collected" }
          : null;
      case "assistant_cart":
        if (!hasAge(product)) return null;
        return {
          code: "age_restricted",
          message:
            "This product is age-restricted. The customer must add it to their cart themselves on the shop's website, where their age is checked at checkout.",
        };
      default:
        return null;
    }
  },

  checkout: {
    argsFromForm: (raw) => ({ age: ageAnswerFromForm(raw) }),
    async prepare({ quote, args, now }) {
      // A date of birth old enough for the oldest limit in the order, and the declaration.
      const minimumAge = orderMinimumAge(quote.lines);
      if (minimumAge === null) return { ok: true };
      const checked = checkAgeAnswer(args.age, minimumAge, shopToday(now));
      if (!checked.ok) {
        return { ok: false, error: "age", message: checked.message, fieldErrors: checked.fieldErrors };
      }
      return {
        ok: true,
        snapshot: {
          age: {
            birthDate: checked.birthDate,
            declaredAt: now.toISOString(),
            declaration: declarationText(minimumAge),
            minimumAge,
          },
        },
      };
    },
    // Alcohol, tobacco and nicotine never go to Stripe: the whole order is paid with the restricted-goods
    // provider or offline.
    cardRefusal: (quote) =>
      hasRestricted(quote) ? { code: "restricted_payment", message: RESTRICTED_CARD_MESSAGE } : null,
  },

  payment: {
    label: "Card",
    note: "Pay now by debit or credit card on our payment partner's secure page",
    available: () => getRestrictedPaymentProvider() !== null,
    async start(deps, args) {
      const provider = getRestrictedPaymentProvider();
      if (!provider)
        return { ok: false, error: "gateway", message: "These items can't be paid for online yet" };
      const r = await startRestrictedPayment({ ...deps, provider }, args);
      return r.ok ? { ok: true, redirectUrl: r.redirectUrl } : r;
    },
    // Back from the restricted-goods provider: ?payment=<id>&token=... (./payments/checkout.ts).
    confirm(deps, query) {
      const payment = typeof query.payment === "string" ? query.payment : "";
      const token = typeof query.token === "string" ? query.token : "";
      if (!payment || !token) return null;
      return lookupRestrictedConfirmation(
        { ...deps, provider: getRestrictedPaymentProvider() },
        payment,
        token,
      );
    },
    provider(deps) {
      const p = deps?.restricted !== undefined ? deps.restricted : getRestrictedPaymentProvider();
      if (!p) return null;
      return {
        name: p.name,
        async refund({ reference, ...rest }) {
          const id = providerPaymentId(p.name, reference);
          if (!id) throw new PaymentGatewayError("This payment has no provider reference");
          return p.refund({ paymentId: id, ...rest });
        },
        webhook: (request, d) => handleRestrictedWebhook(request, { ...d, provider: p }),
      };
    },
  },

  orders: {
    async plan(_tx, snap, now) {
      const age = snap.age;
      if (!age) return null;
      const provider = getAgeVerificationProvider();
      const check: OrderCheck = provider
        ? {
            kind: "age",
            status: "pending",
            provider: provider.name,
            reference: null,
            startedAt: null,
            decidedAt: null,
            decidedBy: null,
            note: null,
          }
        : {
            kind: "age",
            status: "passed",
            provider: "declaration",
            reference: null,
            startedAt: null,
            decidedAt: now.toISOString(),
            decidedBy: "declaration",
            note: `Date of birth and declaration given at checkout (${age.minimumAge}+)`,
          };
      return {
        // What the customer declared, and the check the order must pass.
        order: {
          birthDate: age.birthDate ?? null,
          ageDeclaredAt: new Date(age.declaredAt),
          minimumAge: age.minimumAge,
        },
        checks: [check],
        line: (l) => ({ restricted: l.restricted ?? null, minAge: l.minimumAge ?? null }),
        // The order holds the date of birth now (erased with the account there).
        written: (tx, { paymentId }) => dropSnapshotBirthDate(tx, paymentId),
      };
    },
    // With an age-verification provider: start the check now (the `orders` job retries).
    async afterCreate(deps, { orderId, snapshot }) {
      if (!snapshot.age) return;
      const provider =
        deps.ageVerification !== undefined ? deps.ageVerification : getAgeVerificationProvider();
      await runAgeChecks(
        { db: deps.db, provider, gateway: deps.gateway, restricted: deps.restricted, now: deps.now },
        { orderId, limit: 1 },
      );
    },
    checkLabels: { age: "Age check" },
    staffDecides: ["age"],
  },

  jobs: {
    // Orders waiting in awaiting_checks: start checks that haven't started, record answers that have come.
    async orders(ctx, out) {
      const provider = ctx.ageVerification !== undefined ? ctx.ageVerification : getAgeVerificationProvider();
      if (!provider || ctx.deadline.expired()) return;
      const r = await runAgeChecks(
        { db: ctx.db, provider, gateway: ctx.gateway, restricted: ctx.restricted, now: ctx.now },
        { limit: ctx.batchSize },
      );
      const add = (k: string, n: number) => {
        out.counts[k] = (out.counts[k] ?? 0) + n;
      };
      add("age_checks_started", r.started);
      add("age_checks_passed", r.passed);
      add("age_checks_failed", r.failed);
      add("age_checks_flagged", r.flagged);
      out.errors += r.errors;
    },
    payments: (ctx, out) => reconcileRestricted(ctx, out),
  },

  productFile: restrictedProductFile,

  ui: () => import("./ui").then((m) => m.default),

  discoverability: {
    noun: "age-restricted products",
    checkout: { what: "date of birth", kind: "age" },
    publicFacts: (p) => ({ ageRestricted: hasAge(p) }),
    llmsNote: (p) => (hasAge(p) ? "Age-restricted: the buyer's age is checked at checkout." : null),
    googleFeedExclusion: (p, feed) =>
      hasAge(p) && !feed.restricted ? "age-restricted (switch on in discoverability.googleFeed)" : null,
  },

  catalogue: {
    // Minimum unit pricing for alcohol: refused, and rolled back, if too low or the volume or strength is
    // missing where a minimum applies.
    checkPrices: (tx, scope) => assertAlcoholPricesAllowed(tx, scope),
  },

  launch: {
    settings: () =>
      restrictedLaunchFindings({
        paymentProvider: env.providerChoice("RESTRICTED_PAYMENT_PROVIDER"),
        ageVerificationProvider: env.providerChoice("AGE_VERIFICATION_PROVIDER"),
      }),
    catalogue: (db) => alcoholDetailsLaunchFindings(db),
  },

  personalData: {
    // The date of birth and declaration given at checkout.
    orderColumns: { birthDate: orders.birthDate, ageDeclaredAt: orders.ageDeclaredAt },
    erase: async (tx, where) => ({ birthDates: await eraseBirthDates(tx, where) }),
    erasedLabels: { birthDates: "date(s) of birth" },
  },
};
