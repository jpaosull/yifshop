// Customers in the admin. Support can read; export and deletion (the data-protection actions) are owner only
// and audited. Audit rows hold counts and ids, not the personal data that was exported or erased.

import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  carts,
  customerProfiles,
  customers,
  discounts,
  draftOrders,
  orders,
  products,
  productVariants,
  type StoreExecutor,
  type StoreTx,
  subscriptions,
  waitlist,
} from "@/db";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { moduleExportData, moduleOrderExportColumns } from "@/lib/modules/personal-data";
import { newsletterDataForEmail } from "@/lib/newsletter/service";
import { type ErasureCounts, eraseOrderPersonalData } from "@/lib/orders/erasure";
import { draftInUse } from "./drafts";
import { likeTerm, UserError } from "./form";

const PAGE_SIZE = 50;

export async function listCustomers(db: StoreExecutor, opts: { q?: string; page?: number } = {}) {
  const q = opts.q?.trim();
  const page = Math.max(1, opts.page ?? 1);
  const rows = await db
    .select({
      id: customers.id,
      name: customers.name,
      email: customers.email,
      createdAt: customers.createdAt,
      orderCount: sql<number>`(select count(*)::int from ${orders} o where o.customer_id = customers.id)`,
    })
    .from(customers)
    .where(q ? or(ilike(customers.email, likeTerm(q)), ilike(customers.name, likeTerm(q))) : undefined)
    .orderBy(desc(customers.createdAt))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE, page };
}

export async function getCustomerAdmin(db: StoreExecutor, id: string) {
  const [customer] = await db
    .select({
      id: customers.id,
      name: customers.name,
      email: customers.email,
      emailVerified: customers.emailVerified,
      createdAt: customers.createdAt,
    })
    .from(customers)
    .where(eq(customers.id, id))
    .limit(1);
  if (!customer) return null;
  const customerOrders = await db
    .select({
      id: orders.id,
      number: orders.number,
      status: orders.status,
      currency: orders.currency,
      totalMinor: orders.totalMinor,
      market: orders.market,
      placedAt: orders.placedAt,
    })
    .from(orders)
    .where(eq(orders.customerId, id))
    .orderBy(desc(orders.placedAt))
    .limit(200);
  return { customer, orders: customerOrders };
}

const customerId = z.string().trim().min(1).max(100);

type Ctx<S extends z.ZodType> = { tx: StoreTx; input: z.output<S> };

export const exportCustomerSpec = {
  action: "customer.export",
  permission: "customers:delete",
  input: z.object({ customerId }),
} satisfies MutationSpec<z.ZodType>;

/** The customer's data as one JSON-able object (right of access). The audit row records only what was taken. */
export async function exportCustomer({ tx, input }: Ctx<typeof exportCustomerSpec.input>) {
  const [profile] = await tx.select().from(customers).where(eq(customers.id, input.customerId));
  if (!profile) throw new UserError("Customer not found");
  const customerOrders = await tx
    .select({
      number: orders.number,
      status: orders.status,
      email: orders.email,
      market: orders.market,
      currency: orders.currency,
      subtotalMinor: orders.subtotalMinor,
      discountMinor: orders.discountMinor,
      shippingMinor: orders.shippingMinor,
      taxMinor: orders.taxMinor,
      totalMinor: orders.totalMinor,
      shippingAddress: orders.shippingAddress,
      placedAt: orders.placedAt,
      // What modules keep on the order (a date of birth and declaration).
      ...moduleOrderExportColumns(),
    })
    .from(orders)
    .where(eq(orders.customerId, input.customerId));
  const data = {
    exportedAt: new Date().toISOString(),
    profile: {
      id: profile.id,
      name: profile.name,
      email: profile.email,
      emailVerified: profile.emailVerified,
      createdAt: profile.createdAt,
    },
    orders: customerOrders,
    // What staff saved in the admin: phone, default address and the staff note.
    details:
      (
        await tx
          .select({
            phone: customerProfiles.phone,
            defaultAddress: customerProfiles.defaultAddress,
            staffNote: customerProfiles.staffNote,
            updatedAt: customerProfiles.updatedAt,
          })
          .from(customerProfiles)
          .where(eq(customerProfiles.customerId, input.customerId))
      )[0] ?? null,
    // Orders staff are building for them in the admin and haven't finished.
    draftOrders: await draftDataFor(tx, { customerId: input.customerId, email: profile.email }),
    newsletter: await newsletterDataForEmail(tx, profile.email),
    waitlist: await waitlistDataForEmail(tx, profile.email),
    // What modules keep (health questions and answers: special-category data, in the export, never in the
    // audit row).
    ...(await moduleExportData(tx, input.customerId)),
  };
  return {
    target: { type: "customer", id: input.customerId },
    after: { orders: customerOrders.length },
    result: data,
  } satisfies MutationOutcome<typeof data>;
}

/** Admin draft orders for this account or address that haven't become an order: what staff typed in. */
async function draftDataFor(tx: StoreTx, who: { customerId: string; email: string }) {
  return tx
    .select({
      market: draftOrders.market,
      email: draftOrders.email,
      name: draftOrders.name,
      phone: draftOrders.phone,
      shippingAddress: draftOrders.shippingAddress,
      giftMessage: draftOrders.giftMessage,
      createdAt: draftOrders.createdAt,
    })
    .from(draftOrders)
    .innerJoin(carts, eq(carts.id, draftOrders.cartId))
    .where(
      and(
        or(eq(draftOrders.customerId, who.customerId), eq(draftOrders.email, who.email.toLowerCase())),
        sql`${carts.convertedOrderId} is null`,
      ),
    );
}

/**
 * Erasure: delete the admin drafts for this account or address (their carts, and the drafts with them). A
 * draft that became an order is only its order now, which erasure treats like any other, so it is skipped.
 * So is a draft whose cart is in use (a payment going through, or the customer opened the payment link and
 * has the cart): it is left to the normal cart lifetime. Every one of their staff discount codes loses its
 * description (it holds the reason staff typed) and stops working unless its draft is kept.
 */
async function deleteDrafts(
  tx: StoreTx,
  who: { customerId?: string; email: string },
): Promise<{ deleted: number; kept: number }> {
  const rows = await tx
    .select({
      cartId: draftOrders.cartId,
      linkOpenedAt: draftOrders.linkOpenedAt,
      staffDiscountId: draftOrders.staffDiscountId,
      convertedOrderId: carts.convertedOrderId,
    })
    .from(draftOrders)
    .innerJoin(carts, eq(carts.id, draftOrders.cartId))
    .where(
      who.customerId
        ? or(eq(draftOrders.customerId, who.customerId), eq(draftOrders.email, who.email.toLowerCase()))
        : eq(draftOrders.email, who.email.toLowerCase()),
    )
    .for("update", { of: carts });
  const erase: typeof rows = [];
  let kept = 0;
  for (const r of rows) {
    if (r.convertedOrderId) continue;
    if (await draftInUse(tx, r)) kept += 1;
    else erase.push(r);
  }
  const codes = rows.map((r) => r.staffDiscountId).filter((x): x is string => x !== null);
  if (codes.length > 0) {
    await tx
      .update(discounts)
      .set({ description: "Staff discount", updatedAt: new Date() })
      .where(inArray(discounts.id, codes));
  }
  const gone = erase.map((r) => r.staffDiscountId).filter((x): x is string => x !== null);
  if (gone.length > 0) {
    await tx.update(discounts).set({ active: false }).where(inArray(discounts.id, gone));
  }
  if (erase.length > 0) {
    await tx.delete(carts).where(
      inArray(
        carts.id,
        erase.map((r) => r.cartId),
      ),
    );
  }
  return { deleted: erase.length, kept };
}

/** "Tell me when" sign-ups made with this address (shop opening, coming soon, back in stock). */
async function waitlistDataForEmail(tx: StoreTx, email: string) {
  return tx
    .select({
      market: waitlist.market,
      product: products.title,
      variant: productVariants.title,
      consentText: waitlist.consentText,
      source: waitlist.source,
      createdAt: waitlist.createdAt,
      notifiedAt: waitlist.notifiedAt,
    })
    .from(waitlist)
    .leftJoin(products, eq(products.id, waitlist.productId))
    .leftJoin(productVariants, eq(productVariants.id, waitlist.variantId))
    .where(eq(sql`lower(${waitlist.email})`, email.toLowerCase()))
    .orderBy(waitlist.createdAt);
}

export const deleteCustomerSpec = {
  action: "customer.delete",
  permission: "customers:delete",
  input: z.object({ customerId, confirm: z.literal("DELETE", { error: "Type DELETE to confirm" }) }),
} satisfies MutationSpec<z.ZodType>;

/**
 * Erase the account (right to erasure). Sign-ins and passkeys cascade; orders are kept for tax
 * records but detached from the account (the foreign key sets customer_id to null). "Tell me when"
 * sign-ups made with the account's email are deleted.
 */
export async function deleteCustomer({
  tx,
  input,
}: Ctx<typeof deleteCustomerSpec.input>): Promise<MutationOutcome<void>> {
  const [c] = await tx
    .select({ id: customers.id, email: customers.email })
    .from(customers)
    .where(eq(customers.id, input.customerId));
  if (!c) throw new UserError("Customer not found");
  // Stripe would go on charging their card: subscriptions are cancelled first (from the subscription page).
  const [live] = await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.customerId, input.customerId),
        inArray(subscriptions.status, ["pending", "active", "paused", "past_due"]),
      ),
    )
    .limit(1);
  if (live)
    throw new UserError("This customer has a subscription running. Cancel it first, then delete the account");
  const [{ n: orderCount } = { n: 0 }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(orders)
    .where(eq(orders.customerId, input.customerId));
  const waitlistDeleted = await tx
    .delete(waitlist)
    .where(eq(sql`lower(${waitlist.email})`, c.email.toLowerCase()))
    .returning({ id: waitlist.id });
  const drafts = await deleteDrafts(tx, { customerId: input.customerId, email: c.email });
  const erased = await eraseOrderPersonalData(tx, { customerId: input.customerId });
  // The staff details (customer_profiles) go with the account (cascade).
  await tx.delete(customers).where(eq(customers.id, input.customerId));
  return {
    target: { type: "customer", id: input.customerId },
    before: {
      ordersDetached: orderCount,
      waitlistDeleted: waitlistDeleted.length,
      ...(drafts.deleted > 0 ? { draftsDeleted: drafts.deleted } : {}),
      ...(drafts.kept > 0 ? { draftsInUse: drafts.kept } : {}),
      // Counts only, never what was erased: `birthDatesErased`, `healthAnswersErased`.
      ...Object.fromEntries(
        Object.entries(erased)
          .filter(([k, n]) => k !== "deferred" && n > 0)
          .map(([k, n]) => [`${k}Erased`, n]),
      ),
      ...(erased.deferred > 0 ? { erasureAfterChecks: erased.deferred } : {}),
    },
    result: undefined,
  };
}

export const eraseGuestDataSpec = {
  action: "customer.erase_guest",
  permission: "customers:delete",
  input: z.object({
    email: z.email("Enter the guest's email").max(254),
    confirm: z.literal("ERASE", { error: "Type ERASE to confirm" }),
  }),
} satisfies MutationSpec<z.ZodType>;

/**
 * Right to erasure for a guest (no account): the dates of birth and health answers on orders placed without
 * an account with this email, and their "tell me when" sign-ups. An order still being checked keeps them
 * until it is decided (src/lib/orders/erasure.ts). The orders themselves stay, for tax records.
 */
export async function eraseGuestData({
  tx,
  input,
}: Ctx<typeof eraseGuestDataSpec.input>): Promise<
  MutationOutcome<ErasureCounts & { waitlist: number; drafts: number; draftsInUse: number }>
> {
  const email = input.email.trim();
  const waitlistDeleted = await tx
    .delete(waitlist)
    .where(eq(sql`lower(${waitlist.email})`, email.toLowerCase()))
    .returning({ id: waitlist.id });
  const erased = await eraseOrderPersonalData(tx, { guestEmail: email });
  const { deleted: drafts, kept: draftsInUse } = await deleteDrafts(tx, { email });
  const result = { ...erased, waitlist: waitlistDeleted.length, drafts, draftsInUse };
  // The email itself isn't written to the audit log: only that a guest's data was erased, and how much.
  return { target: { type: "customer", id: "guest" }, after: result, result };
}
