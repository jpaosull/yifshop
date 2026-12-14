// Admin inventory changes as MutationSpecs: run through runAdminMutation (role check, zod, the change and
// its audit row in one transaction), or adminAction in a server action.
import { eq } from "drizzle-orm";
import { z } from "zod";
import { productVariants, type StoreTx } from "@/db";
import { zBool, zCountry, zInt, zJson, zOptInt, zOptText, zText, zUuid } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { lockVariant } from "./core";
import { createLocation, setDefaultLocation, updateLocation } from "./locations";
import { adjustStock, countStock, MAX_STOCK, setHeldBack } from "./stock";
import { cancelTransfer, createTransfer, receiveTransfer, sendTransfer } from "./transfers";

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };
const actorOf = (admin: AdminIdentity) => ({ type: "admin" as const, id: admin.id });

// ---------- Locations ----------

/** Address: one line per line of the textarea, blank lines dropped. */
const zAddressLines = z
  .string()
  .max(1000)
  .optional()
  .transform((v) =>
    (v ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 8),
  );

const locationFields = {
  name: zText(80),
  addressLines: zAddressLines,
  country: z
    .string()
    .optional()
    .transform((v) => (v?.trim() ? v : undefined))
    .pipe(zCountry.optional()),
  region: z
    .string()
    .max(40)
    .optional()
    .transform((v) => (v?.trim() ? v.trim() : null)),
  active: zBool,
  fulfilsOrders: zBool,
  sellsOnline: zBool,
  priority: zInt(0, 10_000),
  notes: zOptText(1000),
};

const toLocation = (i: z.output<z.ZodObject<typeof locationFields>>) => ({
  name: i.name,
  addressLines: i.addressLines,
  country: i.country ?? null,
  // A US state is stored as its upper-case code (the US nexus watcher groups by it).
  region: i.region && i.country === "US" ? i.region.toUpperCase() : (i.region ?? null),
  active: i.active,
  fulfilsOrders: i.fulfilsOrders,
  sellsOnline: i.sellsOnline,
  priority: i.priority,
  notes: i.notes ?? "",
});

export const createLocationSpec = {
  action: "location.create",
  permission: "inventory:manage",
  input: z.object(locationFields),
} satisfies MutationSpec<z.ZodType>;

export async function createLocationAction({
  tx,
  input,
}: Ctx<typeof createLocationSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  const values = toLocation(input);
  const { id } = await createLocation(tx, values);
  return { target: { type: "location", id }, after: values, result: { id } };
}

export const updateLocationSpec = {
  action: "location.update",
  permission: "inventory:manage",
  input: z.object({ id: zUuid, ...locationFields }),
} satisfies MutationSpec<z.ZodType>;

export async function updateLocationAction({
  tx,
  input,
}: Ctx<typeof updateLocationSpec.input>): Promise<MutationOutcome<void>> {
  const values = toLocation(input);
  const { before } = await updateLocation(tx, input.id, values);
  return {
    target: { type: "location", id: input.id },
    before: {
      name: before.name,
      addressLines: before.addressLines,
      country: before.country,
      region: before.region,
      active: before.active,
      fulfilsOrders: before.fulfilsOrders,
      sellsOnline: before.sellsOnline,
      priority: before.priority,
      notes: before.notes,
    },
    after: values,
    result: undefined,
  };
}

export const setDefaultLocationSpec = {
  action: "location.set_default",
  permission: "inventory:manage",
  input: z.object({ id: zUuid }),
} satisfies MutationSpec<z.ZodType>;

export async function setDefaultLocationAction({
  tx,
  input,
}: Ctx<typeof setDefaultLocationSpec.input>): Promise<MutationOutcome<void>> {
  const { previous } = await setDefaultLocation(tx, input.id);
  return {
    target: { type: "location", id: input.id },
    before: { defaultLocationId: previous },
    after: { defaultLocationId: input.id },
    result: undefined,
  };
}

// ---------- Stock ----------

export const adjustStockSpec = {
  action: "stock.adjust",
  permission: "inventory:manage",
  input: z.object({
    variantId: zUuid,
    locationId: zUuid,
    /** Units to add (positive) or take away (negative). */
    delta: zInt(-MAX_STOCK, MAX_STOCK).refine((n) => n !== 0, "Enter a change other than zero"),
    kind: z.enum(["adjustment", "write_off"]).default("adjustment"),
    note: zText(500),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function adjustStockAction({
  tx,
  admin,
  input,
}: Ctx<typeof adjustStockSpec.input>): Promise<MutationOutcome<{ movementId: number }>> {
  const m = await adjustStock(tx, {
    variantId: input.variantId,
    locationId: input.locationId,
    delta: input.delta,
    reason: input.kind,
    note: input.note,
    actor: actorOf(admin),
  });
  return {
    target: { type: "variant", id: input.variantId },
    before: { locationId: input.locationId, ...m.before },
    after: { locationId: input.locationId, ...m.after, kind: input.kind, note: input.note, movementId: m.id },
    result: { movementId: m.id },
  };
}

export const countStockSpec = {
  action: "stock.count",
  permission: "inventory:manage",
  input: z.object({
    variantId: zUuid,
    locationId: zUuid,
    counted: zInt(0, MAX_STOCK),
    note: zOptText(500),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function countStockAction({
  tx,
  admin,
  input,
}: Ctx<typeof countStockSpec.input>): Promise<MutationOutcome<{ movementId: number }>> {
  const m = await countStock(tx, {
    variantId: input.variantId,
    locationId: input.locationId,
    counted: input.counted,
    note: input.note,
    actor: actorOf(admin),
  });
  return {
    target: { type: "variant", id: input.variantId },
    before: { locationId: input.locationId, ...m.before },
    after: { locationId: input.locationId, ...m.after, movementId: m.id },
    result: { movementId: m.id },
  };
}

export const setHeldBackSpec = {
  action: "stock.hold_back",
  permission: "inventory:manage",
  input: z.object({
    variantId: zUuid,
    locationId: zUuid,
    /** Units kept back from sale there; 0 sells them all again. */
    heldBack: zInt(0, MAX_STOCK),
  }),
} satisfies MutationSpec<z.ZodType>;

/** Keep units back from sale at a location. Audited; not a stock movement. */
export async function setHeldBackAction({
  tx,
  input,
}: Omit<Ctx<typeof setHeldBackSpec.input>, "admin">): Promise<
  MutationOutcome<{ before: number; after: number }>
> {
  const r = await setHeldBack(tx, input);
  return {
    target: { type: "variant", id: input.variantId },
    before: { locationId: input.locationId, heldBack: r.before },
    after: { locationId: input.locationId, heldBack: r.after },
    result: r,
  };
}

export const setReorderSpec = {
  action: "variant.reorder",
  permission: "inventory:manage",
  input: z.object({
    variantId: zUuid,
    reorderPoint: zOptInt(0, MAX_STOCK),
    reorderQuantity: zOptInt(1, MAX_STOCK),
  }),
} satisfies MutationSpec<z.ZodType>;

/** Low-stock warning level and how many to reorder. Empty clears either. */
export async function setReorderAction({
  tx,
  input,
}: Ctx<typeof setReorderSpec.input>): Promise<MutationOutcome<void>> {
  await lockVariant(tx, input.variantId);
  const [before] = await tx
    .select({ reorderPoint: productVariants.reorderPoint, reorderQuantity: productVariants.reorderQuantity })
    .from(productVariants)
    .where(eq(productVariants.id, input.variantId));
  const after = { reorderPoint: input.reorderPoint ?? null, reorderQuantity: input.reorderQuantity ?? null };
  await tx
    .update(productVariants)
    .set({ ...after, updatedAt: new Date() })
    .where(eq(productVariants.id, input.variantId));
  return { target: { type: "variant", id: input.variantId }, before, after, result: undefined };
}

// ---------- Transfers ----------

const transferLinesSchema = z
  .array(z.object({ variantId: z.uuid(), quantity: z.number().int().min(1).max(MAX_STOCK) }))
  .min(1)
  .max(200);

export const createTransferSpec = {
  action: "transfer.create",
  permission: "inventory:manage",
  input: z.object({
    fromLocationId: zUuid,
    toLocationId: zUuid,
    /** JSON: [{ "variantId": "...", "quantity": 3 }, ...] */
    lines: zJson(transferLinesSchema),
    note: zOptText(500),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function createTransferAction({
  tx,
  admin,
  input,
}: Ctx<typeof createTransferSpec.input>): Promise<MutationOutcome<{ id: string; number: string }>> {
  const lines = input.lines as z.output<typeof transferLinesSchema>;
  const t = await createTransfer(tx, {
    fromLocationId: input.fromLocationId,
    toLocationId: input.toLocationId,
    lines,
    note: input.note,
    actor: actorOf(admin),
  });
  return {
    target: { type: "stock_transfer", id: t.id },
    after: { number: t.number, from: input.fromLocationId, to: input.toLocationId, lines },
    result: t,
  };
}

const transferIdSpec = (action: string) =>
  ({
    action,
    permission: "inventory:manage",
    input: z.object({ transferId: zUuid }),
  }) satisfies MutationSpec<z.ZodType>;

export const sendTransferSpec = transferIdSpec("transfer.send");
export const cancelTransferSpec = transferIdSpec("transfer.cancel");

export async function sendTransferAction({
  tx,
  admin,
  input,
}: Ctx<typeof sendTransferSpec.input>): Promise<MutationOutcome<void>> {
  await sendTransfer(tx, input.transferId, actorOf(admin));
  return {
    target: { type: "stock_transfer", id: input.transferId },
    before: { status: "draft" },
    after: { status: "in_transit" },
    result: undefined,
  };
}

export async function cancelTransferAction({
  tx,
  admin,
  input,
}: Ctx<typeof cancelTransferSpec.input>): Promise<MutationOutcome<void>> {
  await cancelTransfer(tx, input.transferId, actorOf(admin));
  return {
    target: { type: "stock_transfer", id: input.transferId },
    after: { status: "cancelled" },
    result: undefined,
  };
}

const receivedSchema = z.record(z.uuid(), z.number().int().min(0).max(MAX_STOCK));

export const receiveTransferSpec = {
  action: "transfer.receive",
  permission: "inventory:manage",
  input: z.object({
    transferId: zUuid,
    /** JSON: { "<line id>": units received } for lines that arrived short. Empty: all arrived. */
    received: zJson(receivedSchema.nullable()).optional(),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function receiveTransferAction({
  tx,
  admin,
  input,
}: Ctx<typeof receiveTransferSpec.input>): Promise<MutationOutcome<void>> {
  const received = (input.received ?? {}) as Record<string, number>;
  await receiveTransfer(tx, input.transferId, actorOf(admin), received);
  return {
    target: { type: "stock_transfer", id: input.transferId },
    before: { status: "in_transit" },
    after: { status: "received", received },
    result: undefined,
  };
}
