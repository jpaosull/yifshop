"use server";
// Subscriber self-service: skip the next delivery, pause, resume, cancel. The customer comes from the
// session (never the form) and the change is scoped to their own subscription in lib/subscriptions.
// Rate limited per IP. Next.js rejects server action POSTs from another origin (CSRF).
import { refresh } from "next/cache";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { allowRequest } from "@/lib/checkout/limits";
import { getDb } from "@/lib/db";
import { getPaymentGateway } from "@/lib/payments";
import { env } from "@/lib/security/env";
import { changeOwnSubscription, customerChangeSchema } from "@/lib/subscriptions";

export type SubscriptionActionState = { ok: boolean; message?: string };

export async function changeSubscriptionAction(
  _prev: SubscriptionActionState,
  form: FormData,
): Promise<SubscriptionActionState> {
  const customer = await getCurrentCustomer();
  if (!customer) return { ok: false, message: "Please sign in again" };
  const db = getDb();
  if (!(await allowRequest(db, "selfServicePerIp"))) {
    return { ok: false, message: "Too many requests. Please wait a few minutes" };
  }
  const input = customerChangeSchema.safeParse({ id: form.get("id"), action: form.get("action") });
  if (!input.success) return { ok: false, message: "That change isn't possible" };
  const r = await changeOwnSubscription(
    { db, gateway: env.stripeSecretKey() ? getPaymentGateway() : null },
    { customerId: customer.id, id: input.data.id, action: input.data.action },
  );
  if (r.ok) refresh();
  return r;
}
