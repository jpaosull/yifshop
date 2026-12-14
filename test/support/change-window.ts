// The customer's change window (src/lib/orders/change-window.ts) is one shop-wide setting. Test files run one
// at a time (vitest.config.ts), so a file that needs the window sets it for its own run and clears it after.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll } from "vitest";
import { type StoreDb, shopSettings } from "@/db";

const KEY = "orders.change_window_minutes";

/** Save the window (minutes; 0 is off), or null to remove the row (the shop.config.ts default applies). */
export async function setChangeWindow(db: StoreDb, minutes: number | null): Promise<void> {
  if (minutes === null) {
    await db.delete(shopSettings).where(eq(shopSettings.key, KEY));
    return;
  }
  await db
    .insert(shopSettings)
    .values({ key: KEY, value: minutes })
    .onConflictDoUpdate({ target: shopSettings.key, set: { value: minutes } });
}

/** For the whole file (or describe block): the window is `minutes` long, and back to the default after. */
export function withChangeWindow(db: StoreDb, minutes: number): void {
  beforeAll(() => setChangeWindow(db, minutes));
  afterAll(() => setChangeWindow(db, null));
}
