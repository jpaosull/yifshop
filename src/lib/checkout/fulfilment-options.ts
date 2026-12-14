// What checkout offers for how and when the order arrives, worked out on the server for the page: the
// delivery dates, and each collection point that can take this cart (it has every item and nothing in the
// cart rules collection out) with its own dates. The browser only picks from these; prepareCheckout checks
// the choice again (src/lib/checkout/start-payment.ts).
import type { StoreExecutor } from "@/db";
import type { CartRow } from "@/lib/cart/cart";
import { type CollectionPoint, listCollectionPoints } from "@/lib/collection/points";
import type { Market } from "@/lib/markets";
import { type DatedLine, type DueOptions, dueOptions } from "@/lib/scheduling/data";
import { formatDueDate, slotLabel } from "@/lib/scheduling/time";
import { priceCart } from "./pricing";

export type DueView = {
  choice: DueOptions["choice"];
  reason: DueOptions["reason"];
  hasSlots: boolean;
  dates: { date: string; label: string; slots: { id: string; label: string }[] }[];
};

export type PointView = CollectionPoint & { due: DueView };

export type FulfilmentView = { delivery: DueView; points: PointView[] };

export function dueView(o: DueOptions, locale: string): DueView {
  return {
    choice: o.choice,
    reason: o.reason,
    hasSlots: o.hasSlots,
    dates: o.dates.map((d) => ({
      date: d.date,
      label: formatDueDate(d.date, locale),
      slots: d.slots.map((s) => ({ id: s.id, label: slotLabel(s.startTime, s.endTime) })),
    })),
  };
}

export async function checkoutFulfilmentOptions(
  db: StoreExecutor,
  args: { market: Market; cart: CartRow; lines: readonly DatedLine[]; customerId: string | null; now?: Date },
): Promise<FulfilmentView> {
  const { market: m, lines, now } = args;
  const delivery = dueView(await dueOptions(db, { market: m.key, method: "delivery", lines, now }), m.locale);
  const points: PointView[] = [];
  for (const p of await listCollectionPoints(db, m)) {
    const priced = await priceCart(db, args.cart, {
      customerId: args.customerId,
      collectionPointId: p.id,
      now,
    });
    if (!priced.ok) continue;
    const due = await dueOptions(db, {
      market: m.key,
      method: "collection",
      lines,
      now,
      leadHours: p.readyHours,
    });
    points.push({ ...p, due: dueView(due, m.locale) });
  }
  return { delivery, points };
}
