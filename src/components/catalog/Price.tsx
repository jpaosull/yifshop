// Prices as the storefront shows them: the price now, and while a sale is on the struck-through was-price,
// the saving, when the sale ends and (in EU markets) the lowest price of the 30 days before the sale.
// Every storefront price goes through these components. Pure presentation with no server imports, so it
// renders in server and client components alike (the product page's buy form is a client component).
import { Badge } from "@/components/ui/badge";
import type { EffectivePrice } from "@/lib/catalog/pricing";
import { formatMoney, type Market } from "@/lib/markets";
import { cn } from "@/lib/utils";
import { shop } from "@/shop.config";

/** What the components need from an effective price (src/lib/catalog/pricing.ts). */
export type PriceView = Pick<
  EffectivePrice,
  "amountMinor" | "compareAtMinor" | "onSale" | "saleEndsAt" | "lowestPrior30dMinor"
>;

const SIZES = {
  sm: { now: "font-semibold", was: "text-[15px]" },
  md: { now: "text-lg font-semibold", was: "text-base" },
  lg: { now: "text-[28px] leading-none font-semibold", was: "text-xl" },
} as const;

/** "Save €4 (20%)". The percentage is rounded down so it never claims more than the saving. */
export function savingLabel(
  price: Pick<PriceView, "amountMinor" | "compareAtMinor">,
  market: Market,
): string {
  if (price.compareAtMinor === null) return "";
  const off = price.compareAtMinor - price.amountMinor;
  const pct = Math.floor((off * 100) / price.compareAtMinor);
  return `Save ${formatMoney(off, market)}${pct >= 1 ? ` (${pct}%)` : ""}`;
}

/**
 * "31 December", or "31 December at 18:00" when the sale doesn't end at midnight, in the shop's time zone.
 * The end is exclusive, so a sale ending at midnight is shown as ending the day before.
 */
export function saleEndsLabel(endsAt: Date, market: Market): string {
  const end = new Date(endsAt);
  const time = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: shop.timeZone,
  }).format(end);
  const midnight = time === "00:00";
  const day = new Intl.DateTimeFormat(market.locale, {
    day: "numeric",
    month: "long",
    timeZone: shop.timeZone,
  }).format(midnight ? new Date(end.getTime() - 1) : end);
  if (midnight) return day;
  const clock = new Intl.DateTimeFormat(market.locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: shop.timeZone,
  }).format(end);
  return `${day} at ${clock}`;
}

/**
 * A price. On sale: the sale price, then the was-price struck through; screen readers hear
 * "Was €25, now €20". `detail` (product page) adds the saving, the end date and, in Omnibus markets, the
 * lowest price of the 30 days before the sale.
 */
export function Price({
  price,
  market,
  size = "sm",
  from = false,
  detail = false,
  className,
}: {
  price: PriceView;
  market: Market;
  size?: keyof typeof SIZES;
  /** Prefix "From" (a product whose variants differ in price). */
  from?: boolean;
  detail?: boolean;
  className?: string;
}) {
  const now = formatMoney(price.amountMinor, market);
  const s = SIZES[size];
  const sale = price.onSale && price.compareAtMinor !== null;
  if (!sale) {
    return (
      <p className={cn("tabular-nums", s.now, className)}>
        {from ? "From " : ""}
        {now}
      </p>
    );
  }
  const was = formatMoney(price.compareAtMinor as number, market);
  const lowest =
    detail && market.omnibus && price.lowestPrior30dMinor !== null ? price.lowestPrior30dMinor : null;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
        <span className="sr-only">
          {from ? "From " : ""}Was {was}, now {now}
        </span>
        <span aria-hidden="true" className={s.now}>
          {from ? "From " : ""}
          {now}
        </span>
        <s aria-hidden="true" className={cn("text-muted-foreground", s.was)}>
          {was}
        </s>
        {detail ? (
          <Badge className="h-auto self-center px-2.5 py-0.5 text-sm font-semibold">
            {savingLabel(price, market)}
          </Badge>
        ) : null}
      </p>
      {detail && price.saleEndsAt ? (
        <p className="text-sm text-muted-foreground">Sale ends {saleEndsLabel(price.saleEndsAt, market)}</p>
      ) : null}
      {lowest !== null ? (
        <p className="text-sm text-muted-foreground">
          Lowest price in the 30 days before the sale: {formatMoney(lowest, market)}
        </p>
      ) : null}
    </div>
  );
}

/** The small "Sale" label on product cards. */
export function SaleBadge({ className }: { className?: string }) {
  return <Badge className={cn("h-auto px-3 py-1 text-sm font-semibold", className)}>Sale</Badge>;
}

/**
 * Under a cart, checkout or order line bought on sale: the line's was-price struck through and what the
 * sale saved on it. Nothing when the line wasn't on sale.
 */
export function LineSaving({
  compareAtMinor,
  unitPriceMinor,
  unitPriceBeforeSubscribeMinor,
  quantity,
  market,
  className,
}: {
  compareAtMinor: number | null | undefined;
  unitPriceMinor: number;
  /** Subscription lines: the sale price before the subscribe & save %; the saving shown is the sale's only. */
  unitPriceBeforeSubscribeMinor?: number | null;
  quantity: number;
  market: Market;
  className?: string;
}) {
  const salePrice = unitPriceBeforeSubscribeMinor ?? unitPriceMinor;
  if (compareAtMinor == null || compareAtMinor <= salePrice) return null;
  const was = formatMoney(compareAtMinor * quantity, market);
  const saved = formatMoney((compareAtMinor - salePrice) * quantity, market);
  return (
    <span className={cn("block text-sm font-normal tabular-nums", className)}>
      <span className="sr-only">Was {was}. </span>
      <s aria-hidden="true" className="text-muted-foreground">
        {was}
      </s>{" "}
      <span>You save {saved}</span>
    </span>
  );
}
