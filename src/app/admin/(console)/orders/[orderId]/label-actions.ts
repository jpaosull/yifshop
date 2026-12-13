"use server";
// Carrier label actions on the order screen. Buying records the label (audited) and then asks the provider
// after the commit, with a key that never changes for that label (src/lib/shipping-labels/core.ts).
import { refresh } from "next/cache";
import { adminAction } from "@/lib/admin-data/action";
import { UserError } from "@/lib/admin-data/form";
import { getDb } from "@/lib/db";
import type { ActionState } from "@/lib/security/validation";
import {
  buyLabelSpec,
  completeLabelPurchase,
  recordLabelPurchase,
  voidLabelMutation,
  voidLabelSpec,
} from "@/lib/shipping-labels/core";
import { getLabelProvider } from "@/lib/shipping-labels/registry";

type S = ActionState;
const OFF: S = { ok: false, message: "Carrier labels aren't set up" };

export async function buyLabelAction(prev: S, form: FormData): Promise<S> {
  const provider = getLabelProvider();
  if (!provider) return OFF;
  const run = adminAction(buyLabelSpec, recordLabelPurchase(provider), async (intent) => {
    const r = await completeLabelPurchase({ db: getDb(), provider }, intent);
    if (r.status === "bought") {
      const tracking = r.label.trackingNumber ? `, tracking ${r.label.trackingNumber}` : "";
      return `Label bought${tracking}. Print it, then mark the shipment shipped when it leaves.`;
    }
    if (r.status === "failed") throw new UserError(`The carrier refused the label: ${r.message}`);
    // The label may exist: show it as unconfirmed, and let "Buy label" send the same request again.
    refresh();
    throw new UserError(
      `No answer from the carrier (${r.message}). Try again: the same request is sent, so you won't be charged twice.`,
    );
  });
  return run(prev, form);
}

export async function voidLabelAction(prev: S, form: FormData): Promise<S> {
  const provider = getLabelProvider();
  if (!provider) return OFF;
  const run = adminAction(voidLabelSpec, voidLabelMutation(provider), async () => "Label voided");
  return run(prev, form);
}
