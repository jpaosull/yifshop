// Stock transfers between locations: draft -> in_transit (taken off the origin) -> received (put on at
// the destination), or cancelled (a draft dropped, or an in-transit transfer brought back).
import { and, asc, desc, eq, sql } from "drizzle-orm";
import {
  locations,
  type StockTransferStatus,
  type StoreExecutor,
  type StoreTx,
  stockTransferLines,
  stockTransfers,
} from "@/db";
import type { AuditActor } from "@/lib/audit";
import {
  applyMovement,
  InventoryError,
  isTracked,
  lockVariants,
  must,
  readLevel,
  requireLocation,
} from "./core";
import { MAX_STOCK } from "./stock";

export type TransferLineInput = { variantId: string; quantity: number };

const actorAdminId = (a: AuditActor) => (a.type === "admin" ? a.id : null);

async function lockTransfer(tx: StoreTx, id: string) {
  const [t] = await tx.select().from(stockTransfers).where(eq(stockTransfers.id, id)).for("update");
  if (!t) throw new InventoryError("Transfer not found");
  return t;
}

async function transferLines(tx: StoreExecutor, id: string) {
  return tx
    .select()
    .from(stockTransferLines)
    .where(eq(stockTransferLines.transferId, id))
    .orderBy(asc(stockTransferLines.variantId));
}

/** A draft transfer. Nothing moves until it is sent. Lines for the same variant are added together. */
export async function createTransfer(
  tx: StoreTx,
  args: {
    fromLocationId: string;
    toLocationId: string;
    lines: TransferLineInput[];
    note?: string;
    actor: AuditActor;
  },
): Promise<{ id: string; number: string }> {
  if (args.fromLocationId === args.toLocationId) throw new InventoryError("Pick two different locations");
  await requireLocation(tx, args.fromLocationId);
  await requireLocation(tx, args.toLocationId);
  const merged = new Map<string, number>();
  for (const l of args.lines) {
    if (!Number.isSafeInteger(l.quantity) || l.quantity <= 0 || l.quantity > MAX_STOCK) {
      throw new InventoryError("Each line needs a quantity above zero");
    }
    merged.set(l.variantId, (merged.get(l.variantId) ?? 0) + l.quantity);
  }
  if (merged.size === 0) throw new InventoryError("Add at least one item");
  const variants = await lockVariants(tx, [...merged.keys()]);
  for (const id of merged.keys()) {
    const v = variants.get(id);
    if (!v) throw new InventoryError("Variant not found");
    if (!isTracked(v)) throw new InventoryError(`Stock isn't counted for ${v.sku}`);
  }
  const rows = await tx.execute<{ n: string }>(sql`SELECT nextval('stock_transfer_number_seq')::text AS n`);
  const number = `TR-${must(rows[0]).n}`;
  const [t] = await tx
    .insert(stockTransfers)
    .values({
      number,
      fromLocationId: args.fromLocationId,
      toLocationId: args.toLocationId,
      note: args.note ?? "",
      createdBy: actorAdminId(args.actor),
    })
    .returning({ id: stockTransfers.id });
  await tx
    .insert(stockTransferLines)
    .values([...merged].map(([variantId, quantity]) => ({ transferId: must(t).id, variantId, quantity })));
  return { id: must(t).id, number };
}

/** Send a draft: each line leaves the origin (`transfer_out`). Only free stock can go (not committed). */
export async function sendTransfer(tx: StoreTx, transferId: string, actor: AuditActor): Promise<void> {
  const t = await lockTransfer(tx, transferId);
  if (t.status !== "draft") throw new InventoryError(`A transfer that is ${t.status} can't be sent`);
  const lines = await transferLines(tx, transferId);
  const variants = await lockVariants(
    tx,
    lines.map((l) => l.variantId),
  );
  for (const l of lines) {
    const v = must(variants.get(l.variantId), "variant");
    const level = await readLevel(tx, v.id, t.fromLocationId);
    const free = level.onHand - level.committed;
    if (free < l.quantity) {
      throw new InventoryError(`Only ${Math.max(0, free)} of ${v.sku} are free to send from there`);
    }
    await applyMovement(tx, {
      variant: v,
      locationId: t.fromLocationId,
      reason: "transfer_out",
      onHandDelta: -l.quantity,
      reference: { type: "transfer", id: t.id },
      actor,
      note: t.number,
    });
  }
  await tx
    .update(stockTransfers)
    .set({ status: "in_transit", sentAt: new Date(), updatedAt: new Date() })
    .where(eq(stockTransfers.id, t.id));
}

/**
 * The transfer arrived: each line goes on at the destination (`transfer_in`). `received` gives a count per
 * line id when some went missing (default: everything sent); missing units are recorded on the line and
 * not put anywhere.
 */
export async function receiveTransfer(
  tx: StoreTx,
  transferId: string,
  actor: AuditActor,
  received: Record<string, number> = {},
): Promise<void> {
  const t = await lockTransfer(tx, transferId);
  if (t.status !== "in_transit") throw new InventoryError(`A transfer that is ${t.status} can't be received`);
  const lines = await transferLines(tx, transferId);
  for (const id of Object.keys(received)) {
    if (!lines.some((l) => l.id === id)) throw new InventoryError("That line isn't on this transfer");
  }
  const variants = await lockVariants(
    tx,
    lines.map((l) => l.variantId),
  );
  for (const l of lines) {
    const q = received[l.id] ?? l.quantity;
    if (!Number.isSafeInteger(q) || q < 0 || q > l.quantity) {
      throw new InventoryError(`Received for a line must be between 0 and ${l.quantity}`);
    }
    if (q > 0) {
      await applyMovement(tx, {
        variant: must(variants.get(l.variantId), "variant"),
        locationId: t.toLocationId,
        reason: "transfer_in",
        onHandDelta: q,
        reference: { type: "transfer", id: t.id },
        actor,
        note: q < l.quantity ? `${t.number}: ${l.quantity - q} missing` : t.number,
      });
    }
    await tx.update(stockTransferLines).set({ quantityReceived: q }).where(eq(stockTransferLines.id, l.id));
  }
  await tx
    .update(stockTransfers)
    .set({ status: "received", receivedAt: new Date(), updatedAt: new Date() })
    .where(eq(stockTransfers.id, t.id));
}

/** Drop a draft, or bring an in-transit transfer back to its origin (`transfer_in` there). */
export async function cancelTransfer(tx: StoreTx, transferId: string, actor: AuditActor): Promise<void> {
  const t = await lockTransfer(tx, transferId);
  if (t.status !== "draft" && t.status !== "in_transit") {
    throw new InventoryError(`A transfer that is ${t.status} can't be cancelled`);
  }
  if (t.status === "in_transit") {
    const lines = await transferLines(tx, transferId);
    const variants = await lockVariants(
      tx,
      lines.map((l) => l.variantId),
    );
    for (const l of lines) {
      await applyMovement(tx, {
        variant: must(variants.get(l.variantId), "variant"),
        locationId: t.fromLocationId,
        reason: "transfer_in",
        onHandDelta: l.quantity,
        reference: { type: "transfer", id: t.id },
        actor,
        note: `${t.number} cancelled: back at the origin`,
      });
    }
  }
  await tx
    .update(stockTransfers)
    .set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() })
    .where(eq(stockTransfers.id, t.id));
}

// ---------- Reads ----------

export async function listTransfers(
  db: StoreExecutor,
  opts: { status?: StockTransferStatus; limit?: number } = {},
) {
  const from = sql`(SELECT name FROM ${locations} WHERE id = ${stockTransfers.fromLocationId})`;
  const to = sql`(SELECT name FROM ${locations} WHERE id = ${stockTransfers.toLocationId})`;
  return db
    .select({
      id: stockTransfers.id,
      number: stockTransfers.number,
      status: stockTransfers.status,
      fromLocationId: stockTransfers.fromLocationId,
      fromName: sql<string>`${from}`,
      toLocationId: stockTransfers.toLocationId,
      toName: sql<string>`${to}`,
      units: sql<number>`(SELECT coalesce(sum(quantity), 0)::int FROM ${stockTransferLines} WHERE transfer_id = ${stockTransfers.id})`,
      createdAt: stockTransfers.createdAt,
      sentAt: stockTransfers.sentAt,
      receivedAt: stockTransfers.receivedAt,
    })
    .from(stockTransfers)
    .where(and(opts.status ? eq(stockTransfers.status, opts.status) : undefined))
    .orderBy(desc(stockTransfers.createdAt))
    .limit(opts.limit ?? 100);
}

export async function getTransfer(db: StoreExecutor, id: string) {
  const [t] = await db.select().from(stockTransfers).where(eq(stockTransfers.id, id));
  if (!t) return null;
  return { transfer: t, lines: await transferLines(db, id) };
}
