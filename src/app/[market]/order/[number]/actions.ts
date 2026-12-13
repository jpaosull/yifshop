"use server";
// Guest self-service during the hold: every action re-checks the token from the order email, then the
// library locks the order and re-checks the hold window. Rate limited per IP.
import { refresh } from "next/cache";
import { z } from "zod";
import { answersFromForm } from "@/lib/cart/personalisation";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { allowRequest } from "@/lib/checkout/limits";
import { getDb } from "@/lib/db";
import { marketForKey } from "@/lib/markets";
import {
  cancelHeldOrder,
  editHeldOrder,
  getSelfServiceOrder,
  type SelfServiceError,
} from "@/lib/orders/self-service";
import { getPaymentGateway, paymentsConfigured } from "@/lib/payments";
import { formToObject } from "@/lib/security/validation";

export type SelfServiceState = { ok: boolean; message?: string };

const access = z.object({ number: z.string().min(1).max(32), t: z.string().min(16).max(128) });

const MESSAGES: Record<SelfServiceError, string> = {
  not_found: "This link doesn't work any more",
  closed:
    "The time for changes is over, so we've started on your order. Reply to your confirmation email if something's wrong.",
  invalid: "That change isn't possible",
  address_locked:
    "The address of an order with medicines can't be changed here. Reply to your confirmation email and we'll help.",
};

export async function editLineAction(_prev: SelfServiceState, form: FormData): Promise<SelfServiceState> {
  const db = getDb();
  if (!(await allowRequest(db, "selfServicePerIp")))
    return { ok: false, message: "Too many changes. Please wait a few minutes" };
  const raw = formToObject(form);
  const a = access.safeParse(raw);
  const lineId = z.uuid().safeParse(raw.lineId);
  if (!a.success || !lineId.success) return { ok: false, message: MESSAGES.invalid };
  // The answers are checked against the fields the product had when it was bought (lib/orders/self-service).
  const r = await editHeldOrder(
    db,
    { number: a.data.number, token: a.data.t },
    { lines: [{ lineId: lineId.data, answers: answersFromForm(raw) }] },
  );
  if (!r.ok) {
    const firstFieldError = Object.values(r.fieldErrors ?? {})[0]?.[0];
    return { ok: false, message: firstFieldError ?? MESSAGES[r.error] };
  }
  refresh();
  return { ok: true, message: "Saved" };
}

export async function editAddressAction(_prev: SelfServiceState, form: FormData): Promise<SelfServiceState> {
  const db = getDb();
  if (!(await allowRequest(db, "selfServicePerIp")))
    return { ok: false, message: "Too many changes. Please wait a few minutes" };
  const raw = formToObject(form);
  const a = access.safeParse(raw);
  if (!a.success) return { ok: false, message: MESSAGES.invalid };
  const order = await getSelfServiceOrder(db, a.data.number, a.data.t);
  const market = order ? marketForKey(order.market) : null;
  if (!order?.shippingAddress || !market) return { ok: false, message: MESSAGES.not_found };
  // Same field rules as checkout; the country is fixed to the one paid for.
  const parsed = checkoutDetailsSchema(market).safeParse({
    ...raw,
    email: order.email,
    country: order.shippingAddress.country,
    shippingMethod: "unchanged",
  });
  if (!parsed.success) {
    const fe = z.flattenError(parsed.error).fieldErrors;
    return { ok: false, message: Object.values(fe)[0]?.[0] ?? "Please check the address" };
  }
  const d = parsed.data;
  const r = await editHeldOrder(
    db,
    { number: a.data.number, token: a.data.t },
    {
      shippingAddress: {
        name: d.name,
        line1: d.line1,
        ...(d.line2 ? { line2: d.line2 } : {}),
        city: d.city,
        ...(d.region ? { region: d.region } : {}),
        postalCode: d.postalCode ?? "",
        country: order.shippingAddress.country,
        ...(d.phone ? { phone: d.phone } : {}),
      },
    },
  );
  if (!r.ok) return { ok: false, message: MESSAGES[r.error] };
  refresh();
  return { ok: true, message: "Address saved" };
}

export async function cancelOrderAction(_prev: SelfServiceState, form: FormData): Promise<SelfServiceState> {
  const db = getDb();
  if (!(await allowRequest(db, "selfServicePerIp")))
    return { ok: false, message: "Too many requests. Please wait a few minutes" };
  const a = access.safeParse(formToObject(form));
  if (!a.success || form.get("confirm") !== "yes") return { ok: false, message: "Tick the box to confirm" };
  const r = await cancelHeldOrder(
    // Stripe only when it is set up: a restricted-goods payment is refunded by its own provider.
    { db, gateway: paymentsConfigured() ? getPaymentGateway() : null },
    { number: a.data.number, token: a.data.t },
  );
  if (!r.ok) return { ok: false, message: MESSAGES[r.error] };
  refresh();
  return {
    ok: true,
    message: r.refunded
      ? "Your order is cancelled and your payment is being refunded. Refunds take 5 to 10 days to show."
      : "Your order is cancelled. We'll refund your payment shortly.",
  };
}
