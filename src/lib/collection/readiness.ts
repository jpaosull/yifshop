// Click and collect setup, as the admin sees it (docs/delivery-dates.md): for one location, every condition
// checkout needs before it offers "Collect" there, each passed or failed with what to do about it. The same
// rules as `listCollectionPoints` (src/lib/collection/points.ts), worked out per market so the admin can say
// why a point isn't offered rather than leaving the choice silently missing at checkout.
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { inventoryLevels, locations, products, productVariants, type StoreExecutor } from "@/db";
import { MARKETS, type Market, SHOP_MARKET_KEYS } from "@/lib/markets";
import { formatMoney, isCurrency, money } from "@/lib/money";

export type ReadinessCheck = {
  ok: boolean;
  /** What is true ("Sells online") or what is missing ("No country"). */
  label: string;
  /** What to do about it, when it fails. */
  fix?: string;
};

export type MarketReadiness = {
  key: string;
  name: string;
  /** Collection is offered in this market. */
  offered: boolean;
  /** "Free", "€1.50", or why not ("No fee set", "Ireland doesn't deliver to FR"). */
  detail: string;
};

export type CollectionReadiness = {
  /** "Customers can collect here" is ticked. */
  switchedOn: boolean;
  /** Switched on and offered in at least one market. */
  live: boolean;
  /** Conditions on the location itself. */
  checks: ReadinessCheck[];
  markets: MarketReadiness[];
  /** Counted products of live listings with nothing free here: carts with them can't be collected. */
  missingStock: number;
};

type LocationRow = typeof locations.$inferSelect;

const shopMarkets = (): Market[] =>
  SHOP_MARKET_KEYS.map((k) => Object.values(MARKETS).find((m) => m.key === k)).filter(
    (m): m is Market => m !== undefined,
  );

/** A collection fee as customers see it: "Free" or "€1.50". */
export function feeLabel(minor: number, currency: string, locale: string): string {
  if (minor === 0) return "Free";
  return isCurrency(currency) ? formatMoney(money(minor, currency), locale) : `${minor} ${currency}`;
}

/** Whether collection at this location is offered in each of the shop's markets, and why not. */
export function marketReadiness(row: LocationRow): MarketReadiness[] {
  return shopMarkets().map((m) => {
    const fee = row.collectionFees[m.key];
    const base = { key: m.key, name: m.name };
    if (typeof fee !== "number") return { ...base, offered: false, detail: "No fee set" };
    if (!row.country) return { ...base, offered: false, detail: "Needs the location's country" };
    if (!m.shipTo.includes(row.country)) {
      return { ...base, offered: false, detail: `${m.name} doesn't deliver to ${row.country}` };
    }
    return { ...base, offered: true, detail: feeLabel(fee, m.currency, m.locale) };
  });
}

/** Counted variants of live products with nothing free to sell at the location. */
export async function variantsWithoutStockAt(db: StoreExecutor, locationId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(
      inventoryLevels,
      and(eq(inventoryLevels.variantId, productVariants.id), eq(inventoryLevels.locationId, locationId)),
    )
    .where(
      and(
        eq(products.status, "live"),
        isNotNull(productVariants.stock),
        sql`coalesce(${inventoryLevels.onHand} - ${inventoryLevels.committed} - ${inventoryLevels.heldBack}, 0) <= 0`,
      ),
    );
  return Number(row?.n ?? 0);
}

/** The location-level conditions, in the order the admin fixes them. */
export function locationChecks(row: Pick<LocationRow, "active" | "sellsOnline" | "country" | "region">) {
  const checks: ReadinessCheck[] = [
    row.active
      ? { ok: true, label: "Active" }
      : { ok: false, label: "Inactive", fix: "Tick Active under Details." },
    row.sellsOnline
      ? { ok: true, label: "Sells online" }
      : {
          ok: false,
          label: "Doesn't sell online",
          fix: "Turning collection on here switches on Sells online and Sends orders.",
        },
    row.country
      ? { ok: true, label: `Country: ${row.country}` }
      : { ok: false, label: "No country", fix: "Collected orders are taxed in the location's country." },
  ];
  if (row.country === "US") {
    checks.push(
      row.region
        ? { ok: true, label: `State: ${row.region}` }
        : { ok: false, label: "No state", fix: "A US collection point needs its state for sales tax." },
    );
  }
  return checks;
}

export async function collectionReadiness(db: StoreExecutor, row: LocationRow): Promise<CollectionReadiness> {
  const checks = locationChecks(row);
  const markets = marketReadiness(row);
  const missingStock = await variantsWithoutStockAt(db, row.id);
  const offeredSomewhere = markets.some((m) => m.offered);
  return {
    switchedOn: row.collectionPoint,
    live: row.collectionPoint && checks.every((c) => c.ok) && offeredSomewhere,
    checks,
    markets,
    missingStock,
  };
}

/** Readiness of every location, by priority then name (the Click and collect settings page). */
export async function allCollectionReadiness(db: StoreExecutor) {
  const rows = await db.select().from(locations).orderBy(locations.priority, locations.name);
  return Promise.all(rows.map(async (row) => ({ location: row, ...(await collectionReadiness(db, row)) })));
}

let countryNames: Map<string, string> | null = null;

/** English country names (and a few common short forms) to ISO codes, built once from Intl. */
function namesToCodes(): Map<string, string> {
  if (countryNames) return countryNames;
  const out = new Map<string, string>();
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  const A = "A".charCodeAt(0);
  for (let i = 0; i < 26; i++) {
    for (let j = 0; j < 26; j++) {
      const code = String.fromCharCode(A + i, A + j);
      const name = names.of(code);
      // First code wins: GB before the reserved UK for "United Kingdom".
      const key = name?.toLowerCase();
      if (key && name !== code && !out.has(key)) out.set(key, code);
    }
  }
  for (const [name, code] of [
    ["uk", "GB"],
    ["great britain", "GB"],
    ["england", "GB"],
    ["scotland", "GB"],
    ["wales", "GB"],
    ["northern ireland", "GB"],
    ["usa", "US"],
    ["united states of america", "US"],
    ["republic of ireland", "IE"],
    ["éire", "IE"],
  ] as const) {
    out.set(name, code);
  }
  countryNames = out;
  return out;
}

/** The country an address names on its last lines ("Dublin, Ireland" → IE), or null. */
export function countryFromAddress(lines: readonly string[]): string | null {
  const map = namesToCodes();
  for (const line of [...lines].reverse()) {
    for (const part of line.split(",").reverse()) {
      const code = map.get(part.trim().toLowerCase().replace(/\.$/, ""));
      if (code) return code;
    }
  }
  return null;
}
