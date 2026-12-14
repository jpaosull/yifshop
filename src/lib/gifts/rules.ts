// Gift options at checkout (docs/returns-gifts-details.md): "This is a gift", a message, gift wrap and a gift
// receipt. Pure: the checkout form and the server share the message rules; the server decides everything.
//
// Not offered for orders with age-restricted items (alcohol, tobacco, nicotine) or medicines: those are sold
// to the buyer, whose age or answers were checked, and an age-restricted delivery may need the buyer to show
// ID at the door. A gift for someone else would hand them to a person nobody checked.
import { z } from "zod";
import { checkCustomerText } from "@/lib/cart/abuse";
import { UNPRINTABLE } from "@/lib/cart/limits";

/** Longest gift message, in characters (about what fits on a card). */
export const GIFT_MESSAGE_MAX = 300;

/** What the customer chose at checkout. */
export type GiftChoice = { gift: boolean; message: string; wrap: boolean; receipt: boolean };

export const NO_GIFT: GiftChoice = { gift: false, message: "", wrap: false, receipt: false };

/**
 * The gift message: line breaks kept (at most one blank line), no control or bidi characters, length-limited
 * and through the same abuse check as personalisation (src/lib/cart/abuse.ts). Empty is allowed.
 */
export const giftMessageSchema = z
  .string()
  .transform((s) =>
    s
      .normalize("NFC")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.replace(/[^\S\n]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  )
  .pipe(
    z
      .string()
      .max(GIFT_MESSAGE_MAX, `Keep the message to ${GIFT_MESSAGE_MAX} characters`)
      .refine(
        (s) => !UNPRINTABLE.test(s.replaceAll("\n", "")),
        "The message contains characters we can't use",
      )
      .refine((s) => checkCustomerText(s).ok, "Please choose different wording for the message"),
  );

/** The gift fields posted by the checkout form (isGift, giftMessage, giftWrap, giftReceipt). */
export function giftChoiceFromForm(
  raw: Record<string, unknown>,
): { ok: true; choice: GiftChoice } | { ok: false; message: string } {
  const on = (v: unknown) => v === "on" || v === "true";
  if (!on(raw.isGift)) return { ok: true, choice: NO_GIFT };
  const m = giftMessageSchema.safeParse(typeof raw.giftMessage === "string" ? raw.giftMessage : "");
  if (!m.success) return { ok: false, message: m.error.issues[0]?.message ?? "Check the gift message" };
  return {
    ok: true,
    choice: { gift: true, message: m.data, wrap: on(raw.giftWrap), receipt: on(raw.giftReceipt) },
  };
}

/** Why gifts can't be chosen for this cart, or null when they can. */
export function giftBlockedReason(
  lines: readonly { restricted?: unknown; medicine?: unknown }[],
): string | null {
  if (lines.some((l) => l.restricted)) return "Age-restricted items can't be sent as a gift";
  if (lines.some((l) => l.medicine)) return "Medicines can't be sent as a gift";
  return null;
}
