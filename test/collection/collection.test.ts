// Click and collect (src/lib/collection): a stock location set up as a collection point, the fee per
// market, stock taken only from the point, tax where it is collected, and the collection path through the
// ordinary fulfilment flow: ready for collection (email with the point, hours and instructions; no label),
// then collected. Each test makes its own locations; they stop being collection points afterwards.
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { fulfilments, locations, orders, payments } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { checkoutDetailsSchema, collectionDetailsSchema } from "@/lib/checkout/details";
import { checkoutFulfilmentOptions } from "@/lib/checkout/fulfilment-options";
import { priceCart } from "@/lib/checkout/pricing";
import { startPayment } from "@/lib/checkout/start-payment";
import { listCollectionPoints } from "@/lib/collection/points";
import { collectionReadiness, countryFromAddress } from "@/lib/collection/readiness";
import { sendShipmentEmail } from "@/lib/email/shipment";
import {
  deliverEverythingMutation,
  deliverEverythingSpec,
  shipEverythingMutation,
  shipEverythingSpec,
} from "@/lib/fulfilment/admin";
import { shipmentLabels } from "@/lib/fulfilment/label";
import { packingSlip } from "@/lib/fulfilment/queries";
import { getMarket } from "@/lib/markets";
import { getOrderByGuestToken, issueGuestAccessToken } from "@/lib/orders/access";
import { releaseDueOrders } from "@/lib/orders/release";
import { orderStatusLabel } from "@/lib/orders/status";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { saveCollectionPointAction, saveCollectionPointSpec } from "@/lib/scheduling/admin";
import { euCrossBorderSales } from "@/lib/tax/eu-oss";
import { auditRows, newAdmin, run } from "../admin/helpers";
import {
  ADDRESS,
  fakeGateway,
  intentEvent,
  makeCart,
  makeProduct,
  midYear,
  type TestProduct,
  unusedYear,
} from "../checkout/helpers";
import { level, newLocation, trackedVariant } from "../inventory/helpers";
import { withChangeWindow } from "../support/change-window";
import { testDb, uid } from "../support/db";

const db = testDb();
// These tests use the hold (the customer's change window), which is off by default.
withChangeWindow(db, 30);
const ie = getMarket("ie")!;
const uk = getMarket("uk")!;
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";
const made: string[] = [];

afterAll(async () => {
  if (made.length > 0) {
    await db.update(locations).set({ collectionPoint: false }).where(inArray(locations.id, made));
  }
});

async function point(fields: Record<string, string> = {}) {
  const id = await newLocation(db, { country: "IE", addressLines: ["1 Bakery Lane", "Dublin"] });
  made.push(id);
  const owner = await newAdmin("owner");
  await run(owner, saveCollectionPointSpec, saveCollectionPointAction, {
    locationId: id,
    collectionPoint: "on",
    collectionHours: "Mon to Fri 9:00 to 17:00",
    collectionInstructions: "Ring the <b>side</b> bell",
    collectionReadyHours: "2",
    fee_IE: "1.50",
    ...fields,
  });
  return id;
}

async function cartOf(slug: string, sku: string, quantity: number): Promise<CartRow> {
  const { cart } = await makeCart(db, "IE");
  const r = await addLine(db, cart, { productSlug: slug, sku, quantity, answers: {} });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

function fakeMail() {
  const sent: OutboundEmail[] = [];
  return { sent, sender: async (m: OutboundEmail) => void sent.push(m) };
}

describe("collection points", () => {
  it("are set up per location, audited, and offered only in markets with a fee", async () => {
    const id = await point();
    expect(await auditRows("location.collection", id)).toHaveLength(1);
    const inIe = (await listCollectionPoints(db, ie)).find((p) => p.id === id);
    expect(inIe).toMatchObject({ feeMinor: 150, country: "IE", readyHours: 2 });
    expect((await listCollectionPoints(db, uk)).find((p) => p.id === id)).toBeUndefined();
  });

  it("need a country and a fee; turning one on makes the location sell online", async () => {
    const owner = await newAdmin("owner");
    // Not selling online, and no country yet: the form's country is saved with it.
    const offline = await newLocation(db, { fulfilsOrders: false, country: null });
    made.push(offline);
    await expect(
      run(owner, saveCollectionPointSpec, saveCollectionPointAction, {
        locationId: offline,
        collectionPoint: "on",
        collectionReadyHours: "1",
        fee_IE: "0",
      }),
    ).rejects.toThrow(/country/i);
    await run(owner, saveCollectionPointSpec, saveCollectionPointAction, {
      locationId: offline,
      collectionPoint: "on",
      country: "ie",
      collectionReadyHours: "1",
      fee_IE: "€2",
    });
    const [row] = await db.select().from(locations).where(eq(locations.id, offline));
    expect(row).toMatchObject({
      collectionPoint: true,
      country: "IE",
      sellsOnline: true,
      fulfilsOrders: true,
      collectionFees: { IE: 200 },
    });
    const [audit] = await auditRows("location.collection", offline);
    expect(audit?.after).toMatchObject({ country: "IE", sellsOnline: true });
    expect((await listCollectionPoints(db, ie)).find((p) => p.id === offline)?.feeMinor).toBe(200);

    const noFee = await newLocation(db, { country: "IE" });
    await expect(
      run(owner, saveCollectionPointSpec, saveCollectionPointAction, {
        locationId: noFee,
        collectionPoint: "on",
        collectionReadyHours: "1",
      }),
    ).rejects.toThrow(/fee/);
    // A fee in minor units by mistake reads as the amount typed; nonsense is refused.
    await expect(
      run(owner, saveCollectionPointSpec, saveCollectionPointAction, {
        locationId: noFee,
        collectionPoint: "on",
        collectionReadyHours: "1",
        fee_IE: "1.505",
      }),
    ).rejects.toThrow();
    // Staff without inventory:manage can't change it.
    await expect(
      run(await newAdmin("support"), saveCollectionPointSpec, saveCollectionPointAction, {
        locationId: noFee,
        collectionPoint: "on",
        collectionReadyHours: "1",
        fee_IE: "0",
      }),
    ).rejects.toThrow();
  });

  it("say what stops a location being offered", async () => {
    const id = await newLocation(db, {
      country: null,
      addressLines: ["1 Example Street", "Dublin, Ireland"],
    });
    made.push(id);
    const [row] = await db.select().from(locations).where(eq(locations.id, id));
    const before = await collectionReadiness(db, row!);
    expect(before).toMatchObject({ switchedOn: false, live: false });
    expect(before.checks.find((c) => !c.ok)?.label).toBe("No country");
    expect(countryFromAddress(row!.addressLines)).toBe("IE");

    const ready = await point();
    const [readyRow] = await db.select().from(locations).where(eq(locations.id, ready));
    const after = await collectionReadiness(db, readyRow!);
    expect(after.live).toBe(true);
    expect(after.markets.find((m) => m.key === "IE")).toMatchObject({ offered: true, detail: "€1.50" });
    // A product counted elsewhere but not here can't be collected from here.
    await trackedVariant(db, { [ready]: 0 });
    expect((await collectionReadiness(db, readyRow!)).missingStock).toBeGreaterThan(0);
  });

  it("read a country from an address", () => {
    expect(countryFromAddress(["10 High Street", "London", "United Kingdom"])).toBe("GB");
    expect(countryFromAddress(["1 Main St, Springfield, USA"])).toBe("US");
    expect(countryFromAddress(["Somewhere"])).toBeNull();
  });
});

describe("collecting at checkout", () => {
  it("charges the point's fee, taxes in its country, and sells only what the point has", async () => {
    const at = await point();
    const warehouse = await newLocation(db);
    const v = await trackedVariant(db, { [at]: 3, [warehouse]: 5 });
    const ok = await priceCart(db, await cartOf(v.slug, v.sku, 3), { collectionPointId: at });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.quote.shipping).toMatchObject({ method: "collection", amountMinor: 150 });
    expect(ok.quote.destinationCountry).toBe("IE");
    expect(ok.collection?.id).toBe(at);

    const tooMany = await priceCart(db, await cartOf(v.slug, v.sku, 4), { collectionPointId: at });
    expect(tooMany).toMatchObject({ ok: false, reason: "lines" });
    if (!tooMany.ok && tooMany.reason === "lines") expect(tooMany.problems[0]?.reason).toBe("not_at_point");

    // A point that isn't offered in this market is refused.
    const elsewhere = await priceCart(db, await cartOf(v.slug, v.sku, 1), {
      collectionPointId: crypto.randomUUID(),
    });
    expect(elsewhere).toMatchObject({ ok: false, reason: "collection_point" });
  });

  it("checkout lists only the points that have the whole cart", async () => {
    const has = await point();
    const lacks = await point();
    const v = await trackedVariant(db, { [has]: 2 });
    const cart = await cartOf(v.slug, v.sku, 2);
    const view = await checkoutFulfilmentOptions(db, {
      market: ie,
      cart,
      lines: [{ productId: v.productId, title: "Test item", quantity: 2 }],
      customerId: null,
    });
    const ids = view.points.map((p) => p.id);
    expect(ids).toContain(has);
    expect(ids).not.toContain(lacks);
  });
});

describe("a collection order", () => {
  it("is paid without an address, takes stock at the point, then is made ready and collected", async () => {
    const at = await point();
    const v = await trackedVariant(db, { [at]: 5 });
    const cart = await cartOf(v.slug, v.sku, 2);
    const stripe = fakeGateway();
    const email = `collector-${uid()}@example.test`;
    const details = collectionDetailsSchema().parse({ email, name: "Aoife Byrne", phone: "+353 1 555 0100" });
    // Collecting with no point chosen is refused.
    const noPoint = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details, fulfilment: { method: "collection" } },
    );
    expect(noPoint).toMatchObject({ ok: false, error: "collection" });
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details, fulfilment: { method: "collection", collectionPoint: at } },
    );
    if (!started.ok) throw new Error(started.message);
    await handleStripeEvent(
      { db, guestSecret: GUEST_SECRET, baseUrl: "http://localhost:3000", sendEmail: async () => {} },
      intentEvent("payment_intent.succeeded", stripe.succeed(started.paymentIntentId)),
    );
    const [pay] = await db
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(eq(payments.stripePaymentIntentId, started.paymentIntentId));
    const [o] = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
    expect(o).toMatchObject({
      fulfilmentMethod: "collection",
      collectionLocationId: at,
      collectionName: "Aoife Byrne",
      collectionPhone: "+353 1 555 0100",
      shippingAddress: null,
      shippingMinor: 150,
      taxCountry: "IE",
      status: "held",
    });
    // Past the window for fixing typos: on to processing.
    // An old hold, so this releases only orders like it, not every held order in the test database.
    const OLD = new Date("1999-01-01T00:00:00Z");
    await db.update(orders).set({ holdUntil: OLD }).where(eq(orders.id, o!.id));
    await releaseDueOrders(db, OLD);
    // Reserved at the point, not wherever else stock might be.
    expect((await level(db, v.variantId, at)).committed).toBe(2);

    const staff = await newAdmin("staff");
    const ready = await run(staff, shipEverythingSpec, shipEverythingMutation, {
      orderId: o!.id,
      carrier: "An Post",
      trackingNumber: "RR1",
    });
    const [s] = await db.select().from(fulfilments).where(eq(fulfilments.id, ready.fulfilmentIds[0]!));
    expect(s).toMatchObject({ locationId: at, status: "shipped", carrier: null, trackingNumber: null });
    const [shipped] = await db.select().from(orders).where(eq(orders.id, o!.id));
    expect(shipped?.status).toBe("shipped");
    expect(orderStatusLabel("shipped", "collection")).toBe("Ready for collection");

    // No shipping label for a collection; the packing slip has the collector's name.
    expect(await shipmentLabels(db, ready.fulfilmentIds)).toEqual([]);
    const slip = await packingSlip(db, ready.fulfilmentIds[0]!);
    expect(slip?.order).toMatchObject({ collectionLocationId: at, collectionName: "Aoife Byrne" });

    // The email says where and when to collect, with what staff typed escaped.
    const mail = fakeMail();
    const link = async () => "http://localhost:3000/ie/order/x?t=tok";
    expect(await sendShipmentEmail(db, ready.fulfilmentIds[0]!, link, mail.sender)).toBe("sent");
    const [m] = mail.sent;
    expect(m?.to).toBe(email);
    expect(m?.subject).toContain("ready to collect");
    expect(m?.text).toContain("1 Bakery Lane");
    expect(m?.text).toContain("Mon to Fri 9:00 to 17:00");
    expect(m?.html).toContain("Ring the &lt;b&gt;side&lt;/b&gt; bell");
    expect(m?.html).not.toContain("<b>side</b>");

    await run(staff, deliverEverythingSpec, deliverEverythingMutation, { orderId: o!.id });
    const [done] = await db.select().from(orders).where(eq(orders.id, o!.id));
    expect(done?.status).toBe("delivered");

    // The customer's order page shows the point.
    const { token } = await issueGuestAccessToken(db, o!.id, { secret: "s" });
    const view = await getOrderByGuestToken(db, o!.number, token, { secret: "s" });
    expect(view).toMatchObject({
      fulfilmentMethod: "collection",
      collection: { addressLines: ["1 Bakery Lane", "Dublin"], hours: "Mon to Fri 9:00 to 17:00" },
    });
  });

  it("a delivery order still needs its address", async () => {
    expect(() => checkoutDetailsSchema(ie).parse({ email: "a@example.test", name: "A" })).toThrow();
    expect(checkoutDetailsSchema(ie).parse(ADDRESS.IE).country).toBe("IE");
  });
});

describe("tax where the order is collected (check with your accountant)", () => {
  /** A collection point in another country, offered in `market` with a free collection. */
  async function pointIn(country: string, market: "EU" | "US", region: string | null = null) {
    const id = await newLocation(db, { country, region, addressLines: ["2 Rue Test"] });
    made.push(id);
    await run(await newAdmin("owner"), saveCollectionPointSpec, saveCollectionPointAction, {
      locationId: id,
      collectionPoint: "on",
      collectionReadyHours: "1",
      [`fee_${market}`]: "0",
    });
    return id;
  }

  /** Pay for one item collected at `at` in `market` and return the order the webhook made. */
  async function collectedOrder(
    market: "EU" | "US",
    sku: (p: TestProduct) => string,
    at: string,
    now?: Date,
  ) {
    const p = await makeProduct(db, { fields: [] });
    const { cart } = await makeCart(db, market);
    const added = await addLine(db, cart, { productSlug: p.slug, sku: sku(p), quantity: 1, answers: {} });
    if (!added.ok) throw new Error(added.error);
    const stripe = fakeGateway();
    const details = collectionDetailsSchema().parse({ email: `c-${uid()}@example.test`, name: "Ana Silva" });
    const started = await startPayment(
      { db, gateway: stripe.gateway, now },
      { cart, details, fulfilment: { method: "collection", collectionPoint: at } },
    );
    if (!started.ok) throw new Error(started.message);
    await handleStripeEvent(
      { db, guestSecret: GUEST_SECRET, baseUrl: "http://localhost:3000", sendEmail: async () => {}, now },
      intentEvent("payment_intent.succeeded", stripe.succeed(started.paymentIntentId)),
    );
    const [pay] = await db
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(eq(payments.stripePaymentIntentId, started.paymentIntentId));
    const [o] = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
    return { order: o!, quote: started.quote };
  }

  it("EU: a point in France is a French domestic sale, at the French rate, and not an OSS distance sale", async () => {
    const at = await pointIn("FR", "EU");
    const now = midYear(await unusedYear(db));
    const { order, quote } = await collectedOrder("EU", (p) => p.sku, at, now);
    expect(quote.taxScheme).toBe("domestic");
    expect(quote.lines[0]).toMatchObject({ taxJurisdiction: "FR", taxRateBp: 2000 });
    expect(order).toMatchObject({ taxCountry: "FR", taxScheme: "domestic", fulfilmentMethod: "collection" });
    // Left out of the cross-border total that decides when OSS destination rates start.
    await db.update(orders).set({ status: "processing" }).where(eq(orders.id, order.id));
    expect(await euCrossBorderSales(db, now)).toEqual({ currentYearEurMinor: 0, previousYearEurMinor: 0 });
  });

  it("US: the order is counted in the point's state, which a US point must have", async () => {
    const noState = await newLocation(db, { country: "US" });
    made.push(noState);
    await expect(
      run(await newAdmin("owner"), saveCollectionPointSpec, saveCollectionPointAction, {
        locationId: noState,
        collectionPoint: "on",
        collectionReadyHours: "1",
        fee_US: "0",
      }),
    ).rejects.toThrow(/state/);

    const at = await pointIn("US", "US", "CA");
    const { order, quote } = await collectedOrder("US", (p) => p.usSku, at);
    expect(quote.lines[0]!.taxJurisdiction).toBe("US-CA");
    // orders.tax_region is what the nexus watcher sums per state.
    expect(order).toMatchObject({ taxCountry: "US", taxRegion: "CA", fulfilmentMethod: "collection" });
  });
});
