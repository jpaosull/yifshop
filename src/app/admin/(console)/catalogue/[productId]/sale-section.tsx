// "Put on sale" and "End sale" for a whole product in one market. Per-variant sale prices and dates are set
// in each variant's price form.
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { displayMinor, PRICE_MARKETS, saleIsOn } from "@/lib/catalog/pricing";
import { shop } from "@/shop.config";
import { ActionForm } from "../../_components/action-form";
import { OptionalRow } from "../../_components/optional-row";
import { dateTime } from "../../_components/ui";
import { endProductSaleAction, putProductOnSaleAction } from "../actions";
import { OptionSelect } from "../option-select";
import type { VariantData } from "./variant-section";

export function SaleSection({ productId, variants }: { productId: string; variants: VariantData[] }) {
  const now = new Date();
  // Per market: the variants with a sale set (on now, scheduled or ended but not cleared).
  const sales = PRICE_MARKETS.map((m) => {
    const rows = variants.flatMap((v) =>
      v.prices
        .filter((p) => p.country === m.country && p.currency === m.currency && p.saleAmountMinor !== null)
        .map((p) => ({ sku: v.sku, ...p })),
    );
    return { market: m, rows };
  }).filter((s) => s.rows.length > 0);

  return (
    <OptionalRow
      title="Sale"
      summary={sales.length > 0 ? `Sale set in ${sales.map((x) => x.market.name).join(", ")}` : "No sale"}
      description="Take a percentage off every variant in one market, now or between two times. Discount codes still apply on top of sale prices."
      action={sales.length > 0 ? "Edit" : "Set up"}
    >
      <div className="flex flex-col gap-6">
        {sales.map(({ market, rows }) => (
          <div key={market.country} className="flex flex-col gap-2">
            <h4 className="text-sm font-semibold">{market.name}</h4>
            <ul className="flex flex-col gap-1 text-sm text-muted-foreground tabular-nums">
              {rows.map((r) => (
                <li key={r.sku}>
                  {r.sku}: {displayMinor(r.saleAmountMinor ?? 0, market.currency)} instead of{" "}
                  {displayMinor(r.amountMinor, market.currency)}
                  {saleIsOn(r, now)
                    ? r.saleEndsAt
                      ? `, on now until ${dateTime(r.saleEndsAt)}`
                      : ", on now"
                    : r.saleStartsAt && now < r.saleStartsAt
                      ? `, from ${dateTime(r.saleStartsAt)}`
                      : ", ended"}
                </li>
              ))}
            </ul>
            <ActionForm
              action={endProductSaleAction}
              submit={`End sale in ${market.name}`}
              confirm={`End the sale on every variant in ${market.name}? Prices go back to normal straight away.`}
              danger
            >
              <input type="hidden" name="productId" value={productId} />
              <input type="hidden" name="market" value={market.country} />
            </ActionForm>
          </div>
        ))}

        <ActionForm action={putProductOnSaleAction} submit="Put on sale" className="flex flex-col gap-4">
          <input type="hidden" name="productId" value={productId} />
          <FieldGroup className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sale-market">Market</FieldLabel>
              <OptionSelect
                id="sale-market"
                name="market"
                defaultValue={PRICE_MARKETS[0]?.country ?? ""}
                options={PRICE_MARKETS.map((m) => ({ value: m.country, label: m.name }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="sale-percent">Percent off</FieldLabel>
              <Input id="sale-percent" name="percent" inputMode="decimal" placeholder="20" required />
              <FieldDescription>
                1 to 90. Sale prices are rounded to the nearest cent or penny.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="sale-starts">Starts</FieldLabel>
              <Input id="sale-starts" name="startsAt" type="datetime-local" />
              <FieldDescription>Empty: straight away.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="sale-ends">Ends</FieldLabel>
              <Input id="sale-ends" name="endsAt" type="datetime-local" />
              <FieldDescription>Empty: until you end it.</FieldDescription>
            </Field>
          </FieldGroup>
          <p className="text-xs text-muted-foreground">
            Times are in the shop&apos;s time zone ({shop.timeZone}). This replaces any sale already set in
            that market.
          </p>
        </ActionForm>
      </div>
    </OptionalRow>
  );
}
