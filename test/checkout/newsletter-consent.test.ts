// The checkout's newsletter box: consent is recorded only when the box was ticked, only once an order is
// actually made, and always with the server's own wording. Placing an order doesn't prove who owns the
// address typed in, so only a signed-in customer's own verified address is subscribed at once; everyone
// else gets a confirmation email, sent after the order has committed.

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { customers, newsletterConsentEvents, newsletterSubscribers, orders } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { prepareCheckout, startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { confirmSubscription } from "@/lib/newsletter";
import { NEWSLETTER_CONSENT_TEXT } from "@/lib/newsletter/text";
import { createOrderFromPayment, insertOrderFromSnapshot } from "@/lib/orders/create-from-payment";
import { placeOfflineOrder } from "@/lib/orders/offline";
import { makeCustomer, testDb, uid } from "../support/db";
import { ADDRESS, fakeGateway, makeCart, makeProduct } from "./helpers";

const db = testDb();
const BASE = "http://localhost:3000";
const ACTOR = { type: "system", id: "checkout" } as const;

const guestEmail = () => `news-${randomUUID()}@example.com`;

function collect() {
  const sent: OutboundEmail[] = [];
  return { sent, sender: async (m: OutboundEmail) => void sent.push(m) };
}

/** Only the newsletter confirmations (the offline path also sends the order confirmation). */
const confirmations = (sent: OutboundEmail[]) => sent.filter((m) => m.text.includes("/newsletter/confirm?"));

function confirmToken(msg: OutboundEmail | undefined): string {
  const m = msg?.text.match(/\/newsletter\/confirm\?token=([^\s]+)/);
  if (!m?.[1]) throw new Error("no confirm link in email");
  return decodeURIComponent(m[1]);
}

async function unverifiedCustomer() {
  const id = `cust_unv_${uid()}`;
  const email = `${id}@example.test`;
  await db.insert(customers).values({ id, name: "unv", email, emailVerified: false });
  return { id, email };
}

async function cartWithItem(customerId: string | null = null): Promise<CartRow> {
  const p = await makeProduct(db);
  const { cart } = await makeCart(db, "IE", customerId);
  const r = await addLine(db, cart, {
    productSlug: p.slug,
    sku: p.sku,
    quantity: 1,
    answers: { date: "2019-03-14", name: "Ada" },
  });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

const details = (email: string, extra: Record<string, string>) =>
  checkoutDetailsSchema(getMarket("ie")!).parse({ ...ADDRESS.IE, email, ...extra });

async function consent(email: string) {
  const address = email.toLowerCase();
  const [sub] = await db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, address));
  const events = await db
    .select()
    .from(newsletterConsentEvents)
    .where(eq(newsletterConsentEvents.email, address))
    .orderBy(newsletterConsentEvents.id);
  return { sub, events };
}

/** An offline order (unpaid: the easiest way to abuse the box). */
async function offlineCheckout(
  opts: { email?: string; customerId?: string | null; extra?: Record<string, string> } = {},
) {
  const email = opts.email ?? guestEmail();
  const { sent, sender } = collect();
  const r = await placeOfflineOrder(
    { db, actor: ACTOR, sendEmail: sender, baseUrl: BASE },
    { cart: await cartWithItem(opts.customerId ?? null), details: details(email, opts.extra ?? {}) },
  );
  if (!r.ok) throw new Error(r.message);
  return { email, sent, order: r, ...(await consent(email)) };
}

const ticked = { newsletter: "on" };

describe("checkout newsletter consent", () => {
  it("parses the box as false when it is absent", () => {
    const d = checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE);
    expect(d.newsletter).toBe(false);
  });

  it("rejects any value other than the checkbox's own", () => {
    const r = checkoutDetailsSchema(getMarket("ie")!).safeParse({ ...ADDRESS.IE, newsletter: "yes" });
    expect(r.success).toBe(false);
  });

  it("asks a guest to confirm by email, and doesn't subscribe them", async () => {
    const { email, sent, sub, events } = await offlineCheckout({ extra: ticked });
    expect(sub?.status).toBe("pending");
    expect(sub?.source).toBe("checkout");
    expect(sub?.customerId).toBeNull();
    expect(events.map((e) => e.kind)).toEqual(["subscribe_requested"]);
    expect(events[0]?.consentText).toBe(NEWSLETTER_CONSENT_TEXT);

    const mails = confirmations(sent);
    expect(mails.map((m) => m.to)).toEqual([email]);
    expect(mails[0]?.text).toContain(`${BASE}/newsletter/confirm?token=`);

    // Only the owner of the address, pressing the link, subscribes it.
    expect(await confirmSubscription(db, confirmToken(mails[0]))).toBe("confirmed");
    const after = await consent(email);
    expect(after.sub?.status).toBe("subscribed");
    expect(after.events.map((e) => e.kind)).toEqual(["subscribe_requested", "subscribed"]);
  });

  it("subscribes a signed-in customer's own verified address at once, whatever its case", async () => {
    const customer = await makeCustomer(db, "nlv");
    const { sent, sub, events } = await offlineCheckout({
      email: customer.email.toUpperCase(),
      customerId: customer.id,
      extra: ticked,
    });
    expect(sub?.status).toBe("subscribed");
    expect(sub?.customerId).toBe(customer.id);
    expect(events.map((e) => e.kind)).toEqual(["subscribed"]);
    expect(events[0]?.consentText).toBe(NEWSLETTER_CONSENT_TEXT);
    expect(confirmations(sent)).toHaveLength(0);
  });

  it("asks for confirmation when a signed-in customer orders with another address", async () => {
    const customer = await makeCustomer(db, "nlo");
    const other = await makeCustomer(db, "nlx");
    const { sent, sub, events } = await offlineCheckout({
      email: other.email,
      customerId: customer.id,
      extra: ticked,
    });
    expect(sub?.status).toBe("pending");
    // Not linked to the account that typed it in, nor to the address's own account.
    expect(sub?.customerId).toBeNull();
    expect(events.map((e) => e.kind)).toEqual(["subscribe_requested"]);
    expect(confirmations(sent).map((m) => m.to)).toEqual([other.email]);
  });

  it("asks for confirmation when the signed-in customer's address isn't verified", async () => {
    const customer = await unverifiedCustomer();
    const { sent, sub, events } = await offlineCheckout({
      email: customer.email,
      customerId: customer.id,
      extra: ticked,
    });
    expect(sub?.status).toBe("pending");
    expect(sub?.customerId).toBe(customer.id);
    expect(events.map((e) => e.kind)).toEqual(["subscribe_requested"]);
    expect(confirmations(sent).map((m) => m.to)).toEqual([customer.email]);
  });

  it("stores nothing and sends nothing when the box is left unticked", async () => {
    const { sent, sub, events } = await offlineCheckout({});
    expect(sub).toBeUndefined();
    expect(events).toHaveLength(0);
    expect(confirmations(sent)).toHaveLength(0);
  });

  it("keeps the order when the confirmation email fails", async () => {
    const email = guestEmail();
    const r = await placeOfflineOrder(
      {
        db,
        actor: ACTOR,
        baseUrl: BASE,
        sendEmail: async (m) => {
          if (m.text.includes("/newsletter/confirm?")) throw new Error("mail down");
        },
      },
      { cart: await cartWithItem(), details: details(email, ticked) },
    );
    if (!r.ok) throw new Error(r.message);
    const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, r.orderId));
    expect(order).toBeDefined();
    expect((await consent(email)).sub?.status).toBe("pending");
  });

  it("writes no consent when the order's transaction rolls back", async () => {
    const email = guestEmail();
    const prepared = await prepareCheckout(
      { db },
      { cart: await cartWithItem(), details: details(email, ticked) },
    );
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.snapshot.newsletter).toBe(true);
    let confirmation: unknown = null;
    await expect(
      db.transaction(async (tx) => {
        const r = await insertOrderFromSnapshot(tx, prepared.snapshot, {
          status: "awaiting_payment",
          paymentId: randomUUID(),
          actor: ACTOR,
          reason: "test",
          now: new Date(),
        });
        confirmation = r.newsletterConfirmation;
        throw new Error("order failed");
      }),
    ).rejects.toThrow("order failed");
    // The consent was made inside the transaction (and would have needed an email)...
    expect(confirmation).toMatchObject({ to: email });
    // ...and went with it.
    const { sub, events } = await consent(email);
    expect(sub).toBeUndefined();
    expect(events).toHaveLength(0);
  });
});

describe("checkout newsletter consent on a card payment", () => {
  async function payByCard(email: string, customerId: string | null) {
    const stripe = fakeGateway();
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart: await cartWithItem(customerId), details: details(email, ticked) },
    );
    if (!started.ok) throw new Error(started.message);
    const paid = stripe.succeed(started.paymentIntentId);
    const { sent, sender } = collect();
    const r = await createOrderFromPayment(
      { db, actor: { type: "webhook", id: "stripe" }, sendEmail: sender, baseUrl: BASE },
      paid,
    );
    expect(r.outcome).toBe("created");
    // A second delivery makes no new order and no new consent or email.
    const again = await createOrderFromPayment(
      { db, actor: { type: "webhook", id: "stripe" }, sendEmail: sender, baseUrl: BASE },
      paid,
    );
    expect(again.outcome).toBe("exists");
    return { sent, ...(await consent(email)) };
  }

  it("asks a guest to confirm, emailing them once the order exists", async () => {
    const email = guestEmail();
    const { sent, sub, events } = await payByCard(email, null);
    expect(sub?.status).toBe("pending");
    expect(events.map((e) => e.kind)).toEqual(["subscribe_requested"]);
    expect(confirmations(sent).map((m) => m.to)).toEqual([email]);
  });

  it("subscribes a signed-in customer's own verified address at once", async () => {
    const customer = await makeCustomer(db, "nlc");
    const { sent, sub, events } = await payByCard(customer.email, customer.id);
    expect(sub?.status).toBe("subscribed");
    expect(sub?.customerId).toBe(customer.id);
    expect(events.map((e) => e.kind)).toEqual(["subscribed"]);
    expect(confirmations(sent)).toHaveLength(0);
  });
});
