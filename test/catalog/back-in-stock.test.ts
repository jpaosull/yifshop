// Back-in-stock alerts: a customer signs up for a sold-out variant; when the inventory core takes its
// available-to-sell from 0 to more, the sign-up is due, and sendBackInStockEmails emails it once. A
// decrease never makes anyone due. Email is faked.
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { prices, products, productVariants, waitlist } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import {
  BACK_IN_STOCK_MAX_ATTEMPTS,
  BACK_IN_STOCK_RECHECK_MS,
  backInStockRetryDelayMs,
  joinVariantWaitlist,
  sendBackInStockEmails,
} from "@/lib/checkout/waitlist";
import { leaveWaitlistByToken, waitlistUnsubscribeToken } from "@/lib/checkout/waitlist-unsubscribe";
import { setAvailable, stopTracking } from "@/lib/inventory";
import { testDb, uid } from "../support/db";

const db = testDb();
const actor = { type: "system" as const, id: "test" };

/** A live product with one counted variant priced in IE, `stock` available. */
async function soldOutVariant(stock = 0) {
  const id = uid();
  const [p] = await db
    .insert(products)
    .values({ slug: `bis-${id}`, title: "Back soon", status: "live" })
    .returning({ id: products.id, slug: products.slug });
  const [v] = await db
    .insert(productVariants)
    .values({ productId: p!.id, sku: `BIS-${id}`, title: "Large", stock })
    .returning({ id: productVariants.id });
  await db.insert(prices).values({ variantId: v!.id, currency: "EUR", country: "IE", amountMinor: 1500 });
  return { slug: p!.slug, variantId: v!.id };
}

const setStock = (variantId: string, available: number) =>
  db.transaction((tx) => setAvailable(tx, { variantId, available, actor }));

function fakeSender() {
  const sent: OutboundEmail[] = [];
  return {
    sent,
    sender: async (m: OutboundEmail) => {
      sent.push(m);
    },
  };
}

/**
 * Send everything due at `now` in batches of `limit`, as the job does (other tests' rows may be due too);
 * return the emails that went to these addresses.
 */
async function send(
  to: string[],
  opts: { now?: Date; limit?: number; sender?: (m: OutboundEmail) => Promise<void> } = {},
) {
  const mail = fakeSender();
  const limit = opts.limit ?? 200;
  for (let round = 0; round < 500; round++) {
    const r = await sendBackInStockEmails(db, {
      sender: opts.sender ?? mail.sender,
      baseUrl: "http://localhost:3000",
      now: opts.now,
      limit,
    });
    if (r.processed < limit) break;
  }
  return mail.sent.filter((m) => to.includes(m.to));
}

const rowOf = async (variantId: string, email: string) =>
  (
    await db
      .select()
      .from(waitlist)
      .where(and(eq(waitlist.variantId, variantId), eq(waitlist.email, email)))
  )[0]!;

const join = (email: string, v: { slug: string; variantId: string }, market: "IE" | "GB" = "IE") =>
  joinVariantWaitlist(db, { email, market, productSlug: v.slug, variantId: v.variantId });

describe("back in stock", () => {
  it("emails each sign-up once when stock comes back, never on a decrease", async () => {
    const v = await soldOutVariant(0);
    const a = `a_${uid()}@example.test`;
    const b = `b_${uid()}@example.test`;
    expect(
      await joinVariantWaitlist(db, { email: a, market: "IE", productSlug: v.slug, variantId: v.variantId }),
    ).toBe("joined");
    // A repeat is a no-op.
    await joinVariantWaitlist(db, {
      email: a.toUpperCase(),
      market: "IE",
      productSlug: v.slug,
      variantId: v.variantId,
    });
    expect(await db.select().from(waitlist).where(eq(waitlist.variantId, v.variantId))).toHaveLength(1);
    expect(await send([a, b])).toHaveLength(0);

    // 0 -> 5 through the inventory core: due, and sent once.
    await setStock(v.variantId, 5);
    const first = await send([a, b]);
    expect(first.map((m) => m.to)).toEqual([a]);
    expect(first[0]?.subject).toContain("Back soon, Large is back in stock");
    expect(first[0]?.text).toContain(`/ie/p/${v.slug}?variant=${v.variantId}`);
    expect(await send([a, b])).toHaveLength(0);

    // In stock: no sign-up needed.
    expect(
      await joinVariantWaitlist(db, { email: b, market: "IE", productSlug: v.slug, variantId: v.variantId }),
    ).toBe("in_stock");
    // 5 -> 2 -> 0: decreases mark nobody.
    await setStock(v.variantId, 2);
    await setStock(v.variantId, 0);
    expect(await send([a, b])).toHaveLength(0);

    // b signs up while it is sold out; 0 -> 1 tells b, and never a again.
    await joinVariantWaitlist(db, { email: b, market: "IE", productSlug: v.slug, variantId: v.variantId });
    await setStock(v.variantId, 0);
    expect(await send([a, b])).toHaveLength(0);
    await setStock(v.variantId, 1);
    expect((await send([a, b])).map((m) => m.to)).toEqual([b]);
    expect(await send([a, b])).toHaveLength(0);
  });

  it("waits while the variant can't be bought, and counts stopping counting as back", async () => {
    const v = await soldOutVariant(0);
    const c = `c_${uid()}@example.test`;
    await joinVariantWaitlist(db, { email: c, market: "IE", productSlug: v.slug, variantId: v.variantId });
    // Restocked inside a transaction that rolls back: nobody is due.
    await db
      .transaction(async (tx) => {
        await setAvailable(tx, { variantId: v.variantId, available: 3, actor });
        throw new Error("rollback");
      })
      .catch(() => undefined);
    expect(
      (await db.select().from(waitlist).where(eq(waitlist.variantId, v.variantId)))[0]?.restockedAt,
    ).toBeNull();

    // Back, but switched off before the email went: still due, looked at again an hour later (it still has
    // stock, so no restock would come to mark it again), without holding up anyone else meanwhile.
    await setStock(v.variantId, 3);
    await db.update(productVariants).set({ active: false }).where(eq(productVariants.id, v.variantId));
    const now = new Date();
    expect(await send([c], { now })).toHaveLength(0);
    const waiting = await rowOf(v.variantId, c);
    expect(waiting.restockedAt).not.toBeNull();
    expect(waiting.nextAttemptAt?.getTime()).toBe(now.getTime() + BACK_IN_STOCK_RECHECK_MS);
    await db.update(productVariants).set({ active: true }).where(eq(productVariants.id, v.variantId));
    expect(await send([c], { now })).toHaveLength(0);
    expect(await send([c], { now: new Date(now.getTime() + BACK_IN_STOCK_RECHECK_MS) })).toHaveLength(1);

    // No longer counted (never short) also tells people waiting.
    const w = await soldOutVariant(0);
    const d = `d_${uid()}@example.test`;
    await joinVariantWaitlist(db, { email: d, market: "IE", productSlug: w.slug, variantId: w.variantId });
    await db.transaction((tx) => stopTracking(tx, w.variantId, actor));
    expect(await send([d])).toHaveLength(1);
  });

  it("a variant sold out again before its email went doesn't hold up the others, and is due again on the next restock", async () => {
    const again = await soldOutVariant(0);
    const other = await soldOutVariant(0);
    const a = `again_${uid()}@example.test`;
    const b = `other_${uid()}@example.test`;
    await join(a, again);
    await join(b, other);
    await setStock(again.variantId, 3);
    await setStock(again.variantId, 0);
    await setStock(other.variantId, 2);
    // Batches of one: the sold-out row is looked at and leaves the queue, so the other is still sent.
    expect((await send([a, b], { limit: 1 })).map((m) => m.to)).toEqual([b]);
    expect((await rowOf(again.variantId, a)).restockedAt).toBeNull();
    // The inventory core marks it again when it comes back.
    await setStock(again.variantId, 1);
    expect((await rowOf(again.variantId, a)).restockedAt).not.toBeNull();
    expect((await send([a, b])).map((m) => m.to)).toEqual([a]);
  });

  it("retries a failed send with a growing wait, gives up after the last attempt, and starts again on a restock", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const v = await soldOutVariant(0);
    const e = `fails_${uid()}@example.test`;
    const ok = `ok_${uid()}@example.test`;
    await join(e, v);
    await join(ok, v);
    await setStock(v.variantId, 4);
    const tried: string[] = [];
    const flaky = async (m: OutboundEmail) => {
      tried.push(m.to);
      if (m.to === e) throw new Error("mail server down");
    };
    let now = new Date();
    for (let attempt = 1; attempt <= BACK_IN_STOCK_MAX_ATTEMPTS; attempt++) {
      await send([e, ok], { now, sender: flaky, limit: 1 });
      const row = await rowOf(v.variantId, e);
      expect(row).toMatchObject({ attempts: attempt, notifiedAt: null });
      // Not tried again before its wait is over.
      await send([e], { now, sender: flaky });
      expect(tried.filter((t) => t === e)).toHaveLength(attempt);
      if (attempt < BACK_IN_STOCK_MAX_ATTEMPTS) {
        expect(row.nextAttemptAt?.getTime()).toBe(now.getTime() + backInStockRetryDelayMs(attempt));
        now = row.nextAttemptAt!;
      }
    }
    // Given up: never tried again, and the other sign-up went out on the first pass.
    await send([e], { now: new Date(now.getTime() + 365 * 86_400_000), sender: flaky });
    expect(tried.filter((t) => t === e)).toHaveLength(BACK_IN_STOCK_MAX_ATTEMPTS);
    expect(tried.filter((t) => t === ok)).toHaveLength(1);
    // A new restock is a new chance.
    await setStock(v.variantId, 0);
    await setStock(v.variantId, 2);
    expect(await rowOf(v.variantId, e)).toMatchObject({ attempts: 0, nextAttemptAt: null });
    expect((await send([e, ok])).map((m) => m.to)).toEqual([e]);
    vi.restoreAllMocks();
  });

  it("signing up again after being told starts over; only in a market where it is priced", async () => {
    const v = await soldOutVariant(0);
    const a = `twice_${uid()}@example.test`;
    // Priced in IE only.
    expect(await join(a, v, "GB")).toBe("not_sold_here");
    expect(await join(a, v)).toBe("joined");
    await setStock(v.variantId, 1);
    expect(await send([a])).toHaveLength(1);
    // Sold out again: a second sign-up resets the row, so the next restock tells them again.
    await setStock(v.variantId, 0);
    expect(await join(a.toUpperCase(), v)).toBe("joined");
    expect(await rowOf(v.variantId, a)).toMatchObject({ notifiedAt: null, restockedAt: null });
    expect(await db.select().from(waitlist).where(eq(waitlist.variantId, v.variantId))).toHaveLength(1);
    await setStock(v.variantId, 2);
    expect(await send([a])).toHaveLength(1);
  });

  it("every email links to a page that deletes the sign-up; a tampered link does nothing", async () => {
    const v = await soldOutVariant(0);
    const a = `leave_${uid()}@example.test`;
    await join(a, v);
    await setStock(v.variantId, 1);
    const [mail] = await send([a]);
    const row = await rowOf(v.variantId, a);
    const token = waitlistUnsubscribeToken(row.id);
    expect(mail?.text).toContain(
      `http://localhost:3000/waitlist/unsubscribe?token=${encodeURIComponent(token)}`,
    );
    expect(mail?.html).toContain("/waitlist/unsubscribe?token=");
    expect(await leaveWaitlistByToken(db, `${row.id}.${"0".repeat(64)}`)).toBe("invalid");
    expect(await leaveWaitlistByToken(db, "not-a-token")).toBe("invalid");
    expect(await db.select().from(waitlist).where(eq(waitlist.id, row.id))).toHaveLength(1);
    expect(await leaveWaitlistByToken(db, token)).toBe("left");
    expect(await db.select().from(waitlist).where(eq(waitlist.id, row.id))).toHaveLength(0);
    // The link keeps working (nothing left to delete).
    expect(await leaveWaitlistByToken(db, token)).toBe("left");
  });
});
