// Shop-wide settings kept in the database (shop_settings), so the owner changes them in the admin without a
// deploy. Each setting has a key and a default in src/shop.config.ts; a key without a row reads as its
// default. Read them through the typed helpers next to each feature (getChangeWindowMinutes), and change them
// only through that feature's MutationSpec, which checks the role and writes the audit log.
import { eq } from "drizzle-orm";
import { type StoreExecutor, type StoreTx, shopSettings } from "@/db";

/** Every setting stored in shop_settings. Add a key here before using it. */
export type SettingKey = "orders.change_window_minutes";

/** The stored value, or undefined when the setting has no row (use the default). */
export async function readSetting(db: StoreExecutor, key: SettingKey): Promise<unknown> {
  const [row] = await db
    .select({ value: shopSettings.value })
    .from(shopSettings)
    .where(eq(shopSettings.key, key));
  return row?.value;
}

/** Store a setting's value (inside the caller's audited transaction). */
export async function writeSetting(tx: StoreTx, key: SettingKey, value: unknown): Promise<void> {
  await tx
    .insert(shopSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: shopSettings.key, set: { value, updatedAt: new Date() } });
}
