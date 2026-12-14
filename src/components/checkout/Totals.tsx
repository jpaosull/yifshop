// Order totals table, shared by cart, checkout and the order pages. Pure presentation; amounts in minor units.
import { formatMoney, money } from "@/lib/money";

export type TotalsProps = {
  currency: string;
  locale: string;
  subtotalMinor: number;
  /** What sale prices saved against the was-prices (already inside the subtotal). 0 or absent: no sale. */
  saleSavingsMinor?: number;
  discountMinor: number;
  discountCode?: string | null;
  /** null: not chosen yet. */
  shippingMinor: number | null;
  /** Gift wrap (src/lib/gifts). Null, 0 or absent: none chosen (free wrap shows as "Free" when `giftWrap`). */
  giftWrapMinor?: number | null;
  /** Gift wrap was chosen (shows the row even when it is free). */
  giftWrap?: boolean;
  taxMinor: number;
  taxInclusive: boolean;
  totalMinor: number;
  /** Tax shown is an estimate (delivery country not known yet). */
  taxEstimate?: boolean;
  sellerVatNumber?: string | null;
  /** What the shipping line is called: "Delivery" (default) or "Collection". */
  shippingLabel?: string;
};

export function Totals(p: TotalsProps) {
  const fmt = (minor: number) => formatMoney(money(minor, p.currency), p.locale);
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-y-1.5 text-base [&>dd]:pl-6">
      <dt>Subtotal</dt>
      <dd className="text-right">{fmt(p.subtotalMinor)}</dd>
      {p.discountMinor > 0 ? (
        <>
          <dt>Discount{p.discountCode ? ` (${p.discountCode})` : ""}</dt>
          <dd className="text-right">−{fmt(p.discountMinor)}</dd>
        </>
      ) : null}
      <dt>{p.shippingLabel ?? "Delivery"}</dt>
      <dd className="text-right">
        {p.shippingMinor === null
          ? "Calculated at checkout"
          : p.shippingMinor === 0
            ? "Free"
            : fmt(p.shippingMinor)}
      </dd>
      {(p.giftWrapMinor ?? 0) > 0 || p.giftWrap ? (
        <>
          <dt>Gift wrap</dt>
          <dd className="text-right">{(p.giftWrapMinor ?? 0) === 0 ? "Free" : fmt(p.giftWrapMinor ?? 0)}</dd>
        </>
      ) : null}
      {p.taxInclusive ? null : (
        <>
          <dt>Sales tax</dt>
          <dd className="text-right">{fmt(p.taxMinor)}</dd>
        </>
      )}
      <dt className="mt-2 border-t border-border pt-2 text-lg font-bold">Total</dt>
      <dd className="mt-2 border-t border-border pt-2 text-right text-lg font-bold">{fmt(p.totalMinor)}</dd>
      {(p.saleSavingsMinor ?? 0) > 0 ? (
        // Sale savings plus any discount code: everything the customer saves on this order.
        <>
          <dt className="font-semibold">You save</dt>
          <dd className="text-right font-semibold">{fmt((p.saleSavingsMinor ?? 0) + p.discountMinor)}</dd>
        </>
      ) : null}
      {/* Nothing is said about VAT when none is in the price (a seller that isn't VAT registered). */}
      {p.taxInclusive && p.taxMinor > 0 ? (
        <dd className="col-span-2 pl-0! text-sm text-muted-foreground">
          Includes {p.taxEstimate ? "about " : ""}
          {fmt(p.taxMinor)} VAT{p.sellerVatNumber ? ` (VAT number ${p.sellerVatNumber})` : ""}
        </dd>
      ) : null}
    </dl>
  );
}
