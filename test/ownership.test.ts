// Customer data is scoped to its owner in every query. These tests prove customer A can't see or change
// customer B's orders or account data, and that guest links open only their own order, and expire.

import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { orders } from "@/db";
import { deleteAccount, exportAccountData, getAccountProfile } from "@/lib/db/account";
import {
  claimGuestOrders,
  getOrderByGuestToken,
  getOrderForCustomer,
  issueGuestAccessToken,
  listOrdersForCustomer,
} from "@/lib/orders/access";
import { makeCustomer, makeOrder, testDb } from "./support/db";

const db = testDb();
const SECRET = "test-guest-secret";

let A: { id: string; email: string };
let B: { id: string; email: string };
let orderA: { id: string; number: string };
let orderB: { id: string; number: string };

beforeAll(async () => {
  A = await makeCustomer(db, "a");
  B = await makeCustomer(db, "b");
  orderA = await makeOrder(db, { customerId: A.id, email: A.email });
  orderB = await makeOrder(db, { customerId: B.id, email: B.email });
});

describe("orders are scoped to their owner", () => {
  it("lists only the customer's own orders", async () => {
    const listA = await listOrdersForCustomer(db, A.id);
    expect(listA.map((o) => o.number)).toEqual([orderA.number]);
    const listB = await listOrdersForCustomer(db, B.id);
    expect(listB.map((o) => o.number)).toEqual([orderB.number]);
  });

  it("A cannot open B's order by number", async () => {
    expect(await getOrderForCustomer(db, A.id, orderB.number)).toBeNull();
    const own = await getOrderForCustomer(db, A.id, orderA.number);
    expect(own?.number).toBe(orderA.number);
    expect(own?.lines).toHaveLength(1);
  });

  it("never returns token hashes or other internals", async () => {
    await issueGuestAccessToken(db, orderA.id, { secret: SECRET });
    const own = await getOrderForCustomer(db, A.id, orderA.number);
    expect(JSON.stringify(own)).not.toMatch(/guestAccess|tokenHash/);
  });

  it("refuses an empty customer id instead of matching nothing-or-everything", async () => {
    await expect(listOrdersForCustomer(db, "")).rejects.toThrow();
    await expect(getOrderForCustomer(db, "", orderA.number)).rejects.toThrow();
  });
});

describe("account data is scoped to its owner", () => {
  it("export contains only the requester's data", async () => {
    const data = await exportAccountData(db, A.id);
    expect(data.profile?.id).toBe(A.id);
    expect(data.orders.map((o) => o.number)).toEqual([orderA.number]);
    expect(JSON.stringify(data)).not.toContain(B.id);
    expect(JSON.stringify(data)).not.toContain(orderB.number);
  });

  it("refuses an empty customer id", async () => {
    await expect(exportAccountData(db, "")).rejects.toThrow();
    await expect(getAccountProfile(db, "")).rejects.toThrow();
    await expect(deleteAccount(db, "")).rejects.toThrow();
  });

  it("deleting an account removes only that customer and keeps their orders, detached", async () => {
    const gone = await makeCustomer(db, "gone");
    const kept = await makeOrder(db, { customerId: gone.id, email: gone.email });
    await deleteAccount(db, gone.id);
    expect(await getAccountProfile(db, gone.id)).toBeNull();
    expect(await listOrdersForCustomer(db, gone.id)).toEqual([]);
    const [row] = await db
      .select({ customerId: orders.customerId })
      .from(orders)
      .where(eq(orders.id, kept.id));
    expect(row!.customerId).toBeNull();
    // Everyone else is untouched.
    expect((await getAccountProfile(db, A.id))?.email).toBe(A.email);
    expect((await listOrdersForCustomer(db, A.id)).map((o) => o.number)).toEqual([orderA.number]);
  });
});

describe("guest order links", () => {
  it("open only their own order", async () => {
    const guest1 = await makeOrder(db, { customerId: null, email: "guest1@example.test" });
    const guest2 = await makeOrder(db, { customerId: null, email: "guest2@example.test" });
    const t1 = await issueGuestAccessToken(db, guest1.id, { secret: SECRET });
    const t2 = await issueGuestAccessToken(db, guest2.id, { secret: SECRET });

    expect((await getOrderByGuestToken(db, guest1.number, t1.token, { secret: SECRET }))?.number).toBe(
      guest1.number,
    );
    // Token for order 2 doesn't open order 1, and vice versa.
    expect(await getOrderByGuestToken(db, guest1.number, t2.token, { secret: SECRET })).toBeNull();
    expect(await getOrderByGuestToken(db, guest2.number, t1.token, { secret: SECRET })).toBeNull();
    // Wrong or empty tokens fail.
    expect(await getOrderByGuestToken(db, guest1.number, "nope", { secret: SECRET })).toBeNull();
    expect(await getOrderByGuestToken(db, guest1.number, "", { secret: SECRET })).toBeNull();
    // A different server secret can't validate it either.
    expect(await getOrderByGuestToken(db, guest1.number, t1.token, { secret: "other" })).toBeNull();
  });

  it("stores only a hash of the token", async () => {
    const g = await makeOrder(db, { customerId: null, email: "guest3@example.test" });
    const { token } = await issueGuestAccessToken(db, g.id, { secret: SECRET });
    const [row] = await db.select().from(orders).where(eq(orders.id, g.id));
    expect(row!.guestAccessTokenHash).toBeTruthy();
    expect(row!.guestAccessTokenHash).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("expire", async () => {
    const g = await makeOrder(db, { customerId: null, email: "guest4@example.test" });
    const issuedAt = new Date("2026-01-01T00:00:00Z");
    const { token, expiresAt } = await issueGuestAccessToken(db, g.id, {
      secret: SECRET,
      now: issuedAt,
      ttlDays: 30,
    });
    const justBefore = new Date(expiresAt.getTime() - 1000);
    expect(
      await getOrderByGuestToken(db, g.number, token, { secret: SECRET, now: justBefore }),
    ).not.toBeNull();
    expect(await getOrderByGuestToken(db, g.number, token, { secret: SECRET, now: expiresAt })).toBeNull();
  });

  it("re-issuing replaces the old token", async () => {
    const g = await makeOrder(db, { customerId: null, email: "guest5@example.test" });
    const first = await issueGuestAccessToken(db, g.id, { secret: SECRET });
    const second = await issueGuestAccessToken(db, g.id, { secret: SECRET });
    expect(await getOrderByGuestToken(db, g.number, first.token, { secret: SECRET })).toBeNull();
    expect(await getOrderByGuestToken(db, g.number, second.token, { secret: SECRET })).not.toBeNull();
  });
});

describe("claiming guest orders", () => {
  it("attaches only unowned orders with the same email", async () => {
    const C = await makeCustomer(db, "c");
    const guest = await makeOrder(db, { customerId: null, email: C.email.toUpperCase() });
    const others = await makeOrder(db, { customerId: B.id, email: C.email });
    expect(await claimGuestOrders(db, C.id, C.email)).toBe(1);
    const list = await listOrdersForCustomer(db, C.id);
    expect(list.map((o) => o.number)).toEqual([guest.number]);
    // B's order with the same email stays B's.
    expect((await getOrderForCustomer(db, B.id, others.number))?.number).toBe(others.number);
  });
});
