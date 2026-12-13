// Buying and voiding carrier labels for a pending shipment, through the configured LabelProvider.
//
// Buying follows the refunds' pattern (src/lib/admin-data/orders.ts, recordRefundIntent / sendRefund):
//   1. `label.buy` (MutationSpec, audited, one transaction): lock the order and the shipment, and record a
//      `pending` shipping_labels row whose idempotency key (`label:<row id>`) is fixed from then on. If the
//      shipment already has a pending row (an earlier attempt with no clear answer), that row is reused: same
//      key, same service and weight, so the provider returns the label it may already have made.
//   2. After the commit, completeLabelPurchase asks the provider with that key. Bought: the row is filled in
//      and the shipment gets the carrier and tracking (it is not marked shipped). Refused (a definite
//      LabelProviderError): the row is deleted, so staff can try again. No clear answer (timeout, provider
//      down): the row stays pending and "Buy label" sends it again with the same key: never two labels.
// Voiding (`label.void`) is only for a label whose shipment hasn't left (pending, or cancelled).
import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import {
  fulfilments,
  type ShippingLabelStatus,
  type StoreDb,
  type StoreExecutor,
  type StoreTx,
  shippingLabels,
} from "@/db";
import { UserError, zInt, zUuid } from "@/lib/admin-data/form";
import { writeAudit } from "@/lib/audit";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { lockFulfilment } from "@/lib/fulfilment/core";
import { type ShipmentLabel, shipmentLabels } from "@/lib/fulfilment/label";
import { shop } from "@/shop.config";
import {
  type BoughtLabel,
  type LabelAddress,
  type LabelProvider,
  LabelProviderError,
  type LabelShipment,
} from "./types";

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };

/** Heaviest parcel accepted from the form, in grams. */
export const MAX_WEIGHT_GRAMS = 70_000;

export const labelIdempotencyKey = (labelId: string) => `label:${labelId}`;

// ---------- What is sent ----------

function toAddress(l: ShipmentLabel): LabelAddress | null {
  const a = l.to;
  if (!a) return null;
  return {
    name: a.name,
    lines: [a.line1, a.line2].filter((x): x is string => Boolean(x)),
    city: a.city,
    region: a.region,
    postalCode: a.postalCode,
    country: a.country,
    phone: a.phone,
  };
}

/**
 * The shipment as a label provider sees it. The sender's address is the shipment's location (free-form
 * lines: many providers use the sender address saved in the account instead). Weight: the one given, else
 * the items' weights, else the default parcel (shop.parcel).
 */
export function labelShipmentFrom(label: ShipmentLabel, weightGrams?: number): LabelShipment {
  const to = toAddress(label);
  if (!to) throw new UserError("This order has no delivery address");
  return {
    from: {
      name: label.from.name,
      lines: label.from.lines,
      city: "",
      postalCode: "",
      country: label.from.country ?? "",
    },
    to,
    parcels: [
      {
        weightGrams: weightGrams ?? suggestedWeight(label),
        lengthCm: shop.parcel.lengthCm,
        widthCm: shop.parcel.widthCm,
        heightCm: shop.parcel.heightCm,
      },
    ],
    reference: label.reference,
    ...(label.ageCheck ? { ageCheck: label.ageCheck } : {}),
  };
}

/** The weight to suggest: the items' weights when every item has one, else the default parcel's. */
export function suggestedWeight(label: Pick<ShipmentLabel, "weightGrams">): number {
  return label.weightGrams && label.weightGrams > 0 ? label.weightGrams : shop.parcel.weightGrams;
}

// ---------- Reads ----------

export type CarrierLabel = {
  id: string;
  fulfilmentId: string;
  provider: string;
  status: ShippingLabelStatus;
  service: string;
  weightGrams: number;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  hasFile: boolean;
  costMinor: number | null;
  currency: string | null;
  createdAt: Date;
};

/** The live (pending or bought) label of each of these shipments. */
export async function liveCarrierLabels(
  db: StoreExecutor,
  fulfilmentIds: string[],
): Promise<Map<string, CarrierLabel>> {
  if (fulfilmentIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: shippingLabels.id,
      fulfilmentId: shippingLabels.fulfilmentId,
      provider: shippingLabels.provider,
      status: shippingLabels.status,
      service: shippingLabels.service,
      weightGrams: shippingLabels.weightGrams,
      carrier: shippingLabels.carrier,
      trackingNumber: shippingLabels.trackingNumber,
      trackingUrl: shippingLabels.trackingUrl,
      labelUrl: shippingLabels.labelUrl,
      contentType: shippingLabels.labelContentType,
      costMinor: shippingLabels.costMinor,
      currency: shippingLabels.currency,
      createdAt: shippingLabels.createdAt,
    })
    .from(shippingLabels)
    .where(and(inArray(shippingLabels.fulfilmentId, fulfilmentIds), ne(shippingLabels.status, "voided")));
  return new Map(
    rows.map(({ labelUrl, contentType, ...r }) => [
      r.fulfilmentId,
      { ...r, hasFile: Boolean(labelUrl || contentType) },
    ]),
  );
}

/** A bought label's printable file: a link at the provider, or the stored bytes. */
export async function carrierLabelFile(
  db: StoreExecutor,
  fulfilmentId: string,
): Promise<{ url: string } | { contentType: string; data: Uint8Array; name: string } | null> {
  if (!z.uuid().safeParse(fulfilmentId).success) return null;
  const [r] = await db
    .select({
      url: shippingLabels.labelUrl,
      data: shippingLabels.labelData,
      contentType: shippingLabels.labelContentType,
      tracking: shippingLabels.trackingNumber,
    })
    .from(shippingLabels)
    .where(and(eq(shippingLabels.fulfilmentId, fulfilmentId), eq(shippingLabels.status, "bought")));
  if (!r) return null;
  if (r.url && /^https:\/\//.test(r.url)) return { url: r.url };
  if (r.data && r.contentType) {
    return {
      contentType: r.contentType,
      data: r.data,
      name: `label-${(r.tracking ?? fulfilmentId).replace(/[^\w-]/g, "")}`,
    };
  }
  return null;
}

// ---------- Buy ----------

export const buyLabelSpec = {
  action: "label.buy",
  permission: "orders:update",
  input: z.object({
    orderId: zUuid,
    fulfilmentId: zUuid,
    service: z
      .string()
      .trim()
      .regex(/^[\w.:-]{1,80}$/, "Choose a service"),
    weightGrams: zInt(1, MAX_WEIGHT_GRAMS),
  }),
} satisfies MutationSpec<z.ZodType>;

export type LabelIntent = {
  labelId: string;
  fulfilmentId: string;
  orderId: string;
  adminId: string;
  provider: string;
  service: string;
  idempotencyKey: string;
  shipment: LabelShipment;
  /** An earlier attempt is being sent again. */
  retry: boolean;
};

/** Step 1 of buying a label (see the top of this file): record it, with its key, in the caller's transaction. */
export function recordLabelPurchase(provider: LabelProvider) {
  return async ({
    tx,
    admin,
    input,
  }: Ctx<typeof buyLabelSpec.input>): Promise<MutationOutcome<LabelIntent>> => {
    const { f } = await lockFulfilment(tx, input.fulfilmentId, input.orderId);
    const [live] = await tx
      .select()
      .from(shippingLabels)
      .where(and(eq(shippingLabels.fulfilmentId, f.id), ne(shippingLabels.status, "voided")))
      .for("update");
    if (live?.status === "bought") {
      throw new UserError("This shipment already has a carrier label. Void it first to buy another.");
    }
    if (live && live.provider !== provider.name) {
      throw new UserError(`An unfinished label from "${live.provider}" is on this shipment`);
    }
    if (!live && f.status !== "pending") {
      throw new UserError("Labels can only be bought for a pending shipment");
    }
    const [label] = await shipmentLabels(tx, [f.id]);
    if (!label) throw new UserError("Shipment not found");
    const labelId = live?.id ?? randomUUID();
    const service = live?.service ?? input.service;
    const weightGrams = live?.weightGrams ?? input.weightGrams;
    const shipment = labelShipmentFrom(label, weightGrams);
    const idempotencyKey = live?.idempotencyKey ?? labelIdempotencyKey(labelId);
    if (!live) {
      await tx.insert(shippingLabels).values({
        id: labelId,
        fulfilmentId: f.id,
        provider: provider.name,
        idempotencyKey,
        status: "pending",
        service,
        weightGrams,
        createdBy: admin.id,
      });
    }
    return {
      target: { type: "fulfilment", id: f.id },
      after: { labelId, provider: provider.name, service, weightGrams, retry: Boolean(live) },
      result: {
        labelId,
        fulfilmentId: f.id,
        orderId: f.orderId,
        adminId: admin.id,
        provider: provider.name,
        service,
        idempotencyKey,
        shipment,
        retry: Boolean(live),
      },
    };
  };
}

export type LabelPurchase =
  | { status: "bought"; label: BoughtLabel }
  /** Refused: nothing was bought and the pending row is gone, so it can be tried again. */
  | { status: "failed"; message: string }
  /** No clear answer: the row stays pending; buying again sends the same key. */
  | { status: "uncertain"; message: string };

const httpsOrNull = (u: string | null) => (u && /^https:\/\/\S+$/.test(u) ? u.slice(0, 500) : null);

/** Step 2: ask the provider (after the commit) and record the answer. */
export async function completeLabelPurchase(
  deps: { db: StoreDb; provider: LabelProvider },
  intent: LabelIntent,
): Promise<LabelPurchase> {
  const { db, provider } = deps;
  let bought: BoughtLabel;
  try {
    bought = await provider.buy({
      service: intent.service,
      shipment: intent.shipment,
      idempotencyKey: intent.idempotencyKey,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "error";
    console.error("Label purchase failed", intent.fulfilmentId, err);
    if (err instanceof LabelProviderError && !err.ambiguous) {
      await db
        .delete(shippingLabels)
        .where(and(eq(shippingLabels.id, intent.labelId), eq(shippingLabels.status, "pending")));
      return { status: "failed", message };
    }
    return { status: "uncertain", message };
  }
  const now = new Date();
  const tracking = {
    carrier: bought.carrier.slice(0, 60) || null,
    trackingNumber: bought.trackingNumber?.slice(0, 80) || null,
    trackingUrl: httpsOrNull(bought.trackingUrl),
  };
  await db.transaction(async (tx) => {
    // Order, then shipment, then the label: the lock order of every fulfilment change.
    const { f } = await lockFulfilment(tx, intent.fulfilmentId);
    const updated = await tx
      .update(shippingLabels)
      .set({
        status: "bought",
        providerLabelId: bought.providerLabelId,
        service: bought.service || intent.service,
        ...tracking,
        labelUrl: httpsOrNull(bought.labelUrl),
        labelData: bought.label?.data ?? null,
        labelContentType: bought.label?.contentType ?? null,
        costMinor: bought.costMinor,
        currency: bought.costMinor === null ? null : bought.currency,
        boughtAt: now,
        updatedAt: now,
      })
      .where(and(eq(shippingLabels.id, intent.labelId), eq(shippingLabels.status, "pending")))
      .returning({ id: shippingLabels.id });
    if (updated.length === 0) return; // Another attempt finished first.
    // The pending shipment takes the label's carrier and tracking; it still leaves only when marked shipped.
    if (f.status === "pending") {
      await tx
        .update(fulfilments)
        .set({ ...tracking, updatedAt: now })
        .where(eq(fulfilments.id, f.id));
    }
    await writeAudit(tx, {
      actor: { type: "admin", id: intent.adminId },
      action: "label.bought",
      target: { type: "fulfilment", id: intent.fulfilmentId },
      after: {
        labelId: intent.labelId,
        provider: intent.provider,
        providerLabelId: bought.providerLabelId,
        ...tracking,
        costMinor: bought.costMinor,
        currency: bought.currency,
      },
    });
  });
  return { status: "bought", label: bought };
}

// ---------- Void ----------

export const voidLabelSpec = {
  action: "label.void",
  permission: "orders:update",
  input: z.object({ orderId: zUuid, fulfilmentId: zUuid, labelId: zUuid }),
} satisfies MutationSpec<z.ZodType>;

/**
 * Cancel a bought label at the provider, while its shipment hasn't left. The shipment's carrier and tracking
 * are cleared when they came from this label. The provider is asked inside the transaction: if it refuses,
 * nothing changes here; voiding is safe to repeat at every provider.
 */
export function voidLabelMutation(provider: LabelProvider) {
  return async ({ tx, input }: Ctx<typeof voidLabelSpec.input>): Promise<MutationOutcome<void>> => {
    const { f } = await lockFulfilment(tx, input.fulfilmentId, input.orderId);
    const [l] = await tx
      .select()
      .from(shippingLabels)
      .where(and(eq(shippingLabels.id, input.labelId), eq(shippingLabels.fulfilmentId, f.id)))
      .for("update");
    if (!l) throw new UserError("Label not found on this shipment");
    if (l.status !== "bought" || !l.providerLabelId) {
      throw new UserError(
        l.status === "voided" ? "This label is already voided" : "This label isn't bought yet",
      );
    }
    if (f.status === "shipped" || f.status === "delivered") {
      throw new UserError("This shipment has left, so its label can't be voided");
    }
    if (l.provider !== provider.name) {
      throw new UserError(`This label was bought from "${l.provider}", which isn't the provider set up now`);
    }
    try {
      await provider.void(l.providerLabelId);
    } catch (err) {
      throw new UserError(
        `The carrier didn't void the label: ${err instanceof Error ? err.message : "error"}`,
      );
    }
    const now = new Date();
    await tx
      .update(shippingLabels)
      .set({ status: "voided", voidedAt: now, updatedAt: now })
      .where(eq(shippingLabels.id, l.id));
    if (l.trackingNumber && f.trackingNumber === l.trackingNumber) {
      await tx
        .update(fulfilments)
        .set({ carrier: null, trackingNumber: null, trackingUrl: null, updatedAt: now })
        .where(eq(fulfilments.id, f.id));
    }
    return {
      target: { type: "fulfilment", id: f.id },
      before: { labelId: l.id, status: "bought", trackingNumber: l.trackingNumber },
      after: { labelId: l.id, status: "voided", providerLabelId: l.providerLabelId },
      result: undefined,
    };
  };
}

// ---------- The order screen ----------

export type LabelQuote = {
  weightGrams: number;
  rates: Awaited<ReturnType<LabelProvider["quote"]>>;
  error: string | null;
};

/**
 * What the order screen's shipments show about carrier labels: each shipment's live label, and for pending
 * shipments without one (when a provider is set up and staff may buy), the provider's quote for the
 * suggested weight.
 */
export async function orderLabelPanel(
  db: StoreExecutor,
  provider: LabelProvider | null,
  shipments: { id: string; status: string }[],
  opts: { quote: boolean },
): Promise<{ enabled: boolean; labels: Map<string, CarrierLabel>; quotes: Map<string, LabelQuote> }> {
  const labels = await liveCarrierLabels(
    db,
    shipments.map((s) => s.id),
  );
  const quotes = new Map<string, LabelQuote>();
  const toQuote = shipments.filter((s) => s.status === "pending" && !labels.has(s.id)).map((s) => s.id);
  if (provider && opts.quote && toQuote.length > 0) {
    for (const l of await shipmentLabels(db, toQuote)) {
      const weightGrams = suggestedWeight(l);
      if (!l.to) {
        quotes.set(l.fulfilmentId, { weightGrams, rates: [], error: "The order has no delivery address" });
        continue;
      }
      try {
        const rates = await provider.quote(labelShipmentFrom(l, weightGrams));
        quotes.set(l.fulfilmentId, {
          weightGrams,
          rates,
          error: rates.length ? null : "No services offered",
        });
      } catch (err) {
        console.error("Label quote failed", l.fulfilmentId, err);
        quotes.set(l.fulfilmentId, {
          weightGrams,
          rates: [],
          error: err instanceof Error ? err.message : "The carrier didn't answer",
        });
      }
    }
  }
  return { enabled: provider !== null, labels, quotes };
}
