"use server";
// Ask to return items, from the storefront order page (guest link) or the account order page (signed in).
// Rate limited per IP. Access is re-checked in lib/returns (the signed-in customer's own order, or the guest
// token for that order); the window and quantities are re-checked there under the order's lock.
import { refresh } from "next/cache";
import { z } from "zod";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { allowRequest } from "@/lib/checkout/limits";
import { getDb } from "@/lib/db";
import { notifyReturn, type ReturnAccess, requestCustomerReturn } from "@/lib/returns";
import { formToObject } from "@/lib/security/validation";

export type ReturnRequestState = { ok: boolean; message?: string };

const access = z.object({
  number: z.string().min(1).max(32),
  t: z.string().min(16).max(128).optional(),
});

export async function requestReturnAction(
  _prev: ReturnRequestState,
  form: FormData,
): Promise<ReturnRequestState> {
  const db = getDb();
  if (!(await allowRequest(db, "selfServicePerIp")))
    return { ok: false, message: "Too many requests. Please wait a few minutes" };
  const raw = formToObject(form);
  const a = access.safeParse(raw);
  if (!a.success) return { ok: false, message: "That request isn't possible" };
  let who: ReturnAccess;
  if (a.data.t) {
    who = { kind: "guest", number: a.data.number, token: a.data.t };
  } else {
    const customer = await getCurrentCustomer();
    if (!customer) return { ok: false, message: "Please sign in again" };
    who = { kind: "customer", customerId: customer.id, number: a.data.number };
  }
  const { number: _n, t: _t, ...fields } = raw;
  const r = await requestCustomerReturn(db, who, fields);
  if (!r.ok) {
    if (r.error === "not_found") return { ok: false, message: "This link doesn't work any more" };
    return { ok: false, message: r.message ?? "Please check what you chose" };
  }
  // Saved first; then the email (a failure there goes to the exceptions queue, the request stands).
  await notifyReturn(db, r.returnId, "return_requested", {
    guestToken: who.kind === "guest" ? who.token : undefined,
  });
  refresh();
  return {
    ok: true,
    message: `Thanks. Your return number is ${r.number}. We'll email you how to send the items back.`,
  };
}
