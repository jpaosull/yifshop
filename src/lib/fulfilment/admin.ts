// Admin fulfilment actions as MutationSpecs: role check, zod-validated input, the change and its audit row
// in one transaction (runAdminMutation). Permission `orders:update` (owner, staff, support), the same as the
// orders screen's other status actions. Emails go out after the commit, from the server actions.
import { z } from "zod";
import type { StoreTx } from "@/db";
import { zOptUuid, zText, zUuid } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import {
  cancelShipment,
  cancelUnsent,
  createAndShip,
  createShipment,
  deliverEverything,
  deliverShipment,
  shipEverything,
  shipShipment,
  type Tracking,
} from "./core";

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };
const actor = (admin: AdminIdentity) => ({ type: "admin" as const, id: admin.id });

const zOptLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || null);

const trackingFields = {
  carrier: zOptLine(60),
  trackingNumber: zOptLine(80),
  trackingUrl: zOptLine(500).refine((v) => v === null || /^https:\/\/\S+$/.test(v), {
    error: "The tracking link must start with https://",
  }),
};

const tracking = (i: Tracking): Tracking => ({
  carrier: i.carrier,
  trackingNumber: i.trackingNumber,
  trackingUrl: i.trackingUrl,
});

/** A form value that may be repeated, as an array, keeping empty entries so parallel lists line up. */
const zEach = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]));

/** What the "on its way" emails need after the commit. */
export type ShippedResult = { orderId: string; fulfilmentIds: string[] };

// ---------- Create a shipment ----------

export const createShipmentSpec = {
  action: "fulfilment.create",
  permission: "orders:update",
  input: z
    .object({
      orderId: zUuid,
      /** Empty: where the units are committed. */
      locationId: zOptUuid,
      /** Parallel lists: one quantity per order line shown in the form. Blank or 0 leaves the line out. */
      lineId: zEach.pipe(z.array(zUuid).max(200)),
      quantity: zEach.pipe(
        z.array(
          z
            .string()
            .trim()
            .regex(/^\d{0,4}$/, "Whole number")
            .transform((s) => (s === "" ? 0 : Number(s))),
        ),
      ),
      /** "ship": it leaves now. "pending": saved to pick and pack, marked shipped later. */
      mode: z.enum(["ship", "pending"]).default("ship"),
      note: zOptLine(500),
      ...trackingFields,
    })
    .refine((v) => v.lineId.length === v.quantity.length, { error: "Each item needs a quantity" }),
} satisfies MutationSpec<z.ZodType>;

export async function createShipmentMutation({
  tx,
  admin,
  input,
}: Ctx<typeof createShipmentSpec.input>): Promise<
  MutationOutcome<ShippedResult & { fulfilmentId: string; shipped: boolean }>
> {
  const items = input.lineId.map((orderLineId, i) => ({ orderLineId, quantity: input.quantity[i] ?? 0 }));
  const args = {
    orderId: input.orderId,
    locationId: input.locationId,
    items,
    actor: actor(admin),
    note: input.note ?? undefined,
    tracking: tracking(input),
  };
  if (input.mode === "pending") {
    const r = await createShipment(tx, args);
    return {
      target: { type: "order", id: input.orderId },
      after: {
        fulfilmentId: r.fulfilmentId,
        locationId: r.locationId,
        status: "pending",
        items: items.filter((i) => i.quantity > 0),
        ...tracking(input),
      },
      result: { orderId: input.orderId, fulfilmentIds: [], fulfilmentId: r.fulfilmentId, shipped: false },
    };
  }
  const r = await createAndShip(tx, args);
  return {
    target: { type: "order", id: input.orderId },
    after: {
      fulfilmentId: r.fulfilmentId,
      locationId: r.locationId,
      status: "shipped",
      orderStatus: r.status,
      items: items.filter((i) => i.quantity > 0),
      ...tracking(input),
    },
    result: {
      orderId: input.orderId,
      fulfilmentIds: [r.fulfilmentId],
      fulfilmentId: r.fulfilmentId,
      shipped: true,
    },
  };
}

// ---------- One shipment ----------

const shipmentRef = { orderId: zUuid, fulfilmentId: zUuid };

export const shipShipmentSpec = {
  action: "fulfilment.ship",
  permission: "orders:update",
  input: z.object({ ...shipmentRef, ...trackingFields }),
} satisfies MutationSpec<z.ZodType>;

export async function shipShipmentMutation({
  tx,
  admin,
  input,
}: Ctx<typeof shipShipmentSpec.input>): Promise<MutationOutcome<ShippedResult>> {
  const r = await shipShipment(tx, {
    fulfilmentId: input.fulfilmentId,
    orderId: input.orderId,
    tracking: tracking(input),
    actor: actor(admin),
  });
  return {
    target: { type: "fulfilment", id: input.fulfilmentId },
    before: { status: "pending" },
    after: { status: "shipped", orderId: input.orderId, orderStatus: r.status, ...tracking(input) },
    result: { orderId: input.orderId, fulfilmentIds: [input.fulfilmentId] },
  };
}

export const cancelShipmentSpec = {
  action: "fulfilment.cancel",
  permission: "orders:update",
  input: z.object(shipmentRef),
} satisfies MutationSpec<z.ZodType>;

export async function cancelShipmentMutation({
  tx,
  admin,
  input,
}: Ctx<typeof cancelShipmentSpec.input>): Promise<MutationOutcome<void>> {
  const r = await cancelShipment(tx, { ...input, actor: actor(admin) });
  return {
    target: { type: "fulfilment", id: input.fulfilmentId },
    before: { status: "pending" },
    after: { status: "cancelled", orderId: input.orderId, orderStatus: r.status },
    result: undefined,
  };
}

export const deliverShipmentSpec = {
  action: "fulfilment.deliver",
  permission: "orders:update",
  input: z.object(shipmentRef),
} satisfies MutationSpec<z.ZodType>;

export async function deliverShipmentMutation({
  tx,
  admin,
  input,
}: Ctx<typeof deliverShipmentSpec.input>): Promise<MutationOutcome<void>> {
  const r = await deliverShipment(tx, { ...input, actor: actor(admin) });
  return {
    target: { type: "fulfilment", id: input.fulfilmentId },
    before: { status: "shipped" },
    after: { status: "delivered", orderId: input.orderId, orderStatus: r.status },
    result: undefined,
  };
}

// ---------- Cancel unsent units ----------

export const cancelUnsentSpec = {
  action: "order.cancel_unsent",
  permission: "orders:update",
  input: z.object({
    orderId: zUuid,
    orderLineId: zUuid,
    quantity: z
      .string()
      .trim()
      .regex(/^\d{1,4}$/, "Whole number")
      .transform(Number)
      .refine((n) => n >= 1, "At least 1"),
    reason: zText(500),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function cancelUnsentMutation({
  tx,
  admin,
  input,
}: Ctx<typeof cancelUnsentSpec.input>): Promise<MutationOutcome<{ orderStatus: string }>> {
  const r = await cancelUnsent(tx, { ...input, actor: actor(admin) });
  return {
    target: { type: "order", id: input.orderId },
    after: {
      orderLineId: input.orderLineId,
      quantityCancelled: input.quantity,
      released: r.released,
      reason: input.reason,
      orderStatus: r.status,
    },
    result: { orderStatus: r.status },
  };
}

// ---------- Whole order ----------

export const shipEverythingSpec = {
  action: "order.ship",
  permission: "orders:update",
  input: z.object({ orderId: zUuid, ...trackingFields }),
} satisfies MutationSpec<z.ZodType>;

/** "Mark as shipped": pending shipments and everything still unsent leave now. */
export async function shipEverythingMutation({
  tx,
  admin,
  input,
}: Ctx<typeof shipEverythingSpec.input>): Promise<MutationOutcome<ShippedResult>> {
  const r = await shipEverything(tx, {
    orderId: input.orderId,
    tracking: tracking(input),
    actor: actor(admin),
  });
  return {
    target: { type: "order", id: input.orderId },
    after: { status: r.status, fulfilmentIds: r.fulfilmentIds, ...tracking(input) },
    result: { orderId: input.orderId, fulfilmentIds: r.fulfilmentIds },
  };
}

export const deliverEverythingSpec = {
  action: "order.deliver",
  permission: "orders:update",
  input: z.object({ orderId: zUuid }),
} satisfies MutationSpec<z.ZodType>;

/** "Mark as delivered": every shipment on its way has arrived. */
export async function deliverEverythingMutation({
  tx,
  admin,
  input,
}: Ctx<typeof deliverEverythingSpec.input>): Promise<MutationOutcome<void>> {
  const r = await deliverEverything(tx, { orderId: input.orderId, actor: actor(admin) });
  return {
    target: { type: "order", id: input.orderId },
    before: { status: "shipped" },
    after: { status: r.status },
    result: undefined,
  };
}
