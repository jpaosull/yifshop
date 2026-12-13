"use server";
// Customer account actions. Each one re-reads the customer from the session (never from the form) and
// validates its input. Next.js rejects server action POSTs whose Origin doesn't match the host (CSRF).
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getCurrentCustomer, getCustomerAuth } from "@/lib/auth/customer";
import { getDb } from "@/lib/db";
import { deleteAccount } from "@/lib/db/account";
import { getPaymentGateway } from "@/lib/payments";
import { env } from "@/lib/security/env";
import { type ActionState, actionError, parseForm } from "@/lib/security/validation";
import { cancelAllForCustomer } from "@/lib/subscriptions/customer";

export async function signOutAction(): Promise<void> {
  await getCustomerAuth().api.signOut({ headers: await headers() });
  redirect("/");
}

export async function deleteAccountAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const customer = await getCurrentCustomer();
  if (!customer) return { ok: false, message: "Please sign in again" };
  try {
    parseForm(form, z.object({ confirm: z.literal("DELETE", { error: "Type DELETE to confirm" }) }));
  } catch (err) {
    return actionError(err);
  }
  // Stop Stripe charging the card first; if any subscription can't be cancelled, nothing is deleted.
  const db = getDb();
  const cancelled = await cancelAllForCustomer(
    { db, gateway: env.stripeSecretKey() ? getPaymentGateway() : null },
    customer.id,
  );
  if (!cancelled) {
    return {
      ok: false,
      message:
        "We couldn't cancel your subscriptions just now, so your account wasn't deleted. Please try again in a few minutes.",
    };
  }
  await deleteAccount(db, customer.id);
  await getCustomerAuth()
    .api.signOut({ headers: await headers() })
    .catch(() => undefined);
  redirect("/");
}
