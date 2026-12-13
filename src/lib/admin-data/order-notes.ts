// Internal order notes: a line staff leave on an order for each other ("customer rang, wants it before
// Friday"). Never shown to the customer. Append-only: a wrong note is corrected by adding another.
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { adminUsers, orderNotes, orders, type StoreExecutor, type StoreTx } from "@/db";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { UserError, zText, zUuid } from "./form";

export const ORDER_NOTE_MAX = 2000;

export async function listOrderNotes(db: StoreExecutor, orderId: string) {
  if (!z.uuid().safeParse(orderId).success) return [];
  return db
    .select({
      id: orderNotes.id,
      body: orderNotes.body,
      createdAt: orderNotes.createdAt,
      adminName: adminUsers.name,
    })
    .from(orderNotes)
    .leftJoin(adminUsers, eq(adminUsers.id, orderNotes.adminUserId))
    .where(eq(orderNotes.orderId, orderId))
    .orderBy(asc(orderNotes.createdAt), asc(orderNotes.id));
}

export const addOrderNoteSpec = {
  action: "order.note_add",
  permission: "orders:update",
  input: z.object({ orderId: zUuid, body: zText(ORDER_NOTE_MAX) }),
} satisfies MutationSpec<z.ZodType>;

export async function addOrderNote({
  tx,
  admin,
  input,
}: {
  tx: StoreTx;
  admin: AdminIdentity;
  input: z.output<typeof addOrderNoteSpec.input>;
}): Promise<MutationOutcome<{ id: number }>> {
  const [order] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, input.orderId));
  if (!order) throw new UserError("Order not found");
  const [row] = await tx
    .insert(orderNotes)
    .values({ orderId: input.orderId, adminUserId: admin.id, body: input.body })
    .returning({ id: orderNotes.id });
  return {
    target: { type: "order", id: input.orderId },
    after: { noteId: row!.id, body: input.body },
    result: { id: row!.id },
  };
}
