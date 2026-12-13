// Checkout availability for this request. Same switches as checkoutAvailability, except that signed-in
// staff (an active admin session allowed to update orders) can shop and check out while a market is closed,
// to place test or phone orders. Never opens an unknown market. Reads the admin cookie, so request-time only.

import { unstable_rethrow } from "next/navigation";
import type { StoreExecutor } from "@/db";
import { can } from "@/lib/auth/admin/roles";
import { getCurrentAdminSession } from "@/lib/auth/admin/session";
import { type CheckoutAvailability, checkoutAvailability } from "./config";

export async function checkoutAvailabilityForRequest(
  db: StoreExecutor,
  marketCode: string,
): Promise<CheckoutAvailability & { staff?: true }> {
  const avail = await checkoutAvailability(db, marketCode);
  if (avail.open || avail.market === null) return avail;
  if (await isShoppingStaff()) return { open: true, market: avail.market, staff: true };
  return avail;
}

/** An active admin session that may place and change orders. */
export async function isShoppingStaff(): Promise<boolean> {
  let s: Awaited<ReturnType<typeof getCurrentAdminSession>>;
  try {
    s = await getCurrentAdminSession();
  } catch (err) {
    // Next's own signals (dynamic rendering, redirects) must pass through.
    unstable_rethrow(err);
    // No request (scripts, tests): there is no admin cookie, so no staff.
    return false;
  }
  return s?.stage === "active" && can(s.admin.role, "orders:update");
}
