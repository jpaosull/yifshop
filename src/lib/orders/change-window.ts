// The change window: minutes after payment in which the customer may fix their details or cancel the order
// themselves. A paid order waits in `held` until it ends (src/lib/orders/release.ts), then moves on to
// `processing`. Off (0) unless the owner switches it on in the admin (Settings, Orders); `holdMinutes` in
// src/shop.config.ts is the default while nothing is saved. Orders staff create and mark as paid, and
// subscription renewals, never wait in it. Turning it off leaves orders already held as they are: their
// window runs out by itself, or staff start preparing them now.
import { and, eq, like } from "drizzle-orm";
import { z } from "zod";
import { payments, type StoreExecutor, type StoreTx } from "@/db";
import { zInt } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { readSetting, writeSetting } from "@/lib/settings/store";
import { shop } from "@/shop.config";

/** The longest window the admin accepts: a day. */
export const CHANGE_WINDOW_MAX_MINUTES = 1440;

/** The choices the settings screen offers (0: off). A saved or default value outside them is added. */
export const CHANGE_WINDOW_CHOICES = [0, 15, 30, 60] as const;

const KEY = "orders.change_window_minutes";

function clamp(n: unknown): number | null {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return Math.min(CHANGE_WINDOW_MAX_MINUTES, Math.max(0, Math.trunc(n)));
}

/** The default from src/shop.config.ts, used while nothing is saved. */
export function defaultChangeWindowMinutes(): number {
  return clamp(shop.holdMinutes) ?? 0;
}

/** The change window now, in minutes; 0 when it is off. Read where a paid order moves on, and by the pages. */
export async function getChangeWindowMinutes(db: StoreExecutor): Promise<number> {
  return clamp(await readSetting(db, KEY)) ?? defaultChangeWindowMinutes();
}

/** The idempotency key prefix of the payment staff record when they mark a draft as paid. */
export const STAFF_PAID_KEY_PREFIX = "staff-paid:";

/** Whether staff marked this order as paid from a draft (such an order never waits in the window). */
export async function paidByStaff(db: StoreExecutor, orderId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.orderId, orderId), like(payments.idempotencyKey, `${STAFF_PAID_KEY_PREFIX}%`)))
    .limit(1);
  return row !== undefined;
}

/** "30 minutes", "1 minute". */
export function minutesText(n: number): string {
  return `${n} minute${n === 1 ? "" : "s"}`;
}

export const saveChangeWindowSpec = {
  action: "settings.change_window",
  permission: "settings:write",
  input: z.object({ minutes: zInt(0, CHANGE_WINDOW_MAX_MINUTES) }),
} satisfies MutationSpec<z.ZodType>;

/** Save the change window. Orders already held keep the window they were given. */
export async function saveChangeWindow({
  tx,
  input,
}: {
  tx: StoreTx;
  input: z.output<typeof saveChangeWindowSpec.input>;
}): Promise<MutationOutcome<void>> {
  const before = await getChangeWindowMinutes(tx);
  await writeSetting(tx, KEY, input.minutes);
  return {
    target: { type: "setting", id: KEY },
    before: { minutes: before },
    after: { minutes: input.minutes },
    result: undefined,
  };
}
