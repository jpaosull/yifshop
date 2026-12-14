import { connection } from "next/server";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { listShopProducts } from "@/lib/catalog";
import { getDb } from "@/lib/db";
import type { Market } from "@/lib/markets";
import { shop } from "@/shop.config";
import { ProductCard } from "./ProductCard";

const grid = "grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3";

/** Most products a grid reads and shows (shop.config.ts productGridLimit). */
export const PRODUCT_GRID_LIMIT = shop.productGridLimit ?? 500;

/**
 * Every product sold in this market (up to PRODUCT_GRID_LIMIT, in shop order), read from the database on
 * each request (prices and stock are always current). Render it inside <Suspense> so the rest of the page
 * keeps its prerendered shell.
 */
export async function ProductGrid({
  market,
  exclude,
  heading,
}: {
  market: Market;
  /** A product slug to leave out (the one the page is already showing). */
  exclude?: string;
  /** Shown above the grid, only when there is something to list. */
  heading?: string;
}) {
  await connection();
  // One more when one is left out, so the grid still shows up to the limit.
  const all = await listShopProducts(getDb(), market, { limit: PRODUCT_GRID_LIMIT + (exclude ? 1 : 0) });
  const list = (exclude ? all.filter((p) => p.slug !== exclude) : all).slice(0, PRODUCT_GRID_LIMIT);
  if (list.length === 0) {
    return exclude ? null : (
      <Empty className="items-start rounded-2xl bg-muted p-6 text-left">
        <EmptyDescription className="text-lg">
          Nothing is for sale in {market.name} just yet. Please check back soon.
        </EmptyDescription>
      </Empty>
    );
  }
  return (
    <section aria-label={heading ?? "Products"}>
      {heading ? <h2 className="mb-6 text-[28px] leading-none">{heading}</h2> : null}
      <ul className={grid}>
        {list.map((p, i) => (
          <li key={p.id} className="odd:[--tilt:-1.5deg] even:[--tilt:1.5deg]">
            <ProductCard product={p} market={market} eager={!heading && i < 3} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The grid's Suspense fallback: three quiet squares. */
export function ProductGridSkeleton() {
  return (
    <div aria-hidden="true" className={grid}>
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="aspect-square rounded-2xl" />
      ))}
    </div>
  );
}
