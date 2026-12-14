// A variant's full edit, on its own page (variants/[variantId]): its option values, SKU, barcode, photo,
// stock, weight, cost and position; its prices and sale per market; its margin; its stock by location.
// The table on the product page edits the common fields in place; this is everything.
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { getProductAdmin } from "@/lib/catalog/admin";
import {
  displayBp,
  displayMinor,
  MARKET_CURRENCY,
  type Margin,
  marginFor,
  marginLabel,
  PRICE_MARKETS,
  saleIsOn,
  vatRateForProduct,
} from "@/lib/catalog/pricing";
import { utcToShopLocal } from "@/lib/catalog/sale-time";
import type { VariantLevel } from "@/lib/inventory/queries-admin";
import { CURRENCIES } from "@/lib/money";
import { shop } from "@/shop.config";
import { ActionForm } from "../../_components/action-form";
import { Badge, dateTime, Section } from "../../_components/ui";
import { saveVariantAction, setVariantPricesAction } from "../actions";
import { OptionSelect } from "../option-select";
import { addVariantAction } from "../variant-actions";
import { PhotoChoice } from "./photo-choice";

export type VariantData = NonNullable<Awaited<ReturnType<typeof getProductAdmin>>>["variants"][number];
/** An option with its values that can be chosen (not archived). */
export type VariantOption = { id: string; name: string; values: { id: string; label: string }[] };

function marginTone(m: Margin): "success" | "warning" | "critical" | "neutral" {
  if (m.status === "ok") return "success";
  if (m.status === "below_floor") return "warning";
  if (m.status === "loss") return "critical";
  return "neutral";
}

export function VariantSection({
  productId,
  variant,
  taxClass,
  canWrite,
  levels = null,
  options = [],
  valueIds = {},
  photos = [],
  position,
}: {
  productId: string;
  variant: VariantData | null;
  /** The product's kind of goods for tax (products.tax_class): picks the VAT taken off for the margin. */
  taxClass: string;
  canWrite: boolean;
  /** Stock per location for a counted variant; null when the viewer can't see inventory. */
  levels?: VariantLevel[] | null;
  /** The product's options: a variant has one value of each. */
  options?: VariantOption[];
  /** The variant's value id per option id. */
  valueIds?: Record<string, string>;
  photos?: { src: string; alt: string }[];
  /** Position for a new variant (after the others). */
  position?: number;
}) {
  const v = variant;
  const rowFor = (country: string) =>
    v?.prices.find((p) => p.country === country && p.currency === MARKET_CURRENCY[country]);
  const priceFor = (country: string) => rowFor(country)?.amountMinor;
  const now = new Date();

  // Margin per market: the price there, less VAT, against what one unit costs the shop.
  const marginRows = v
    ? PRICE_MARKETS.flatMap((m) => {
        const price = priceFor(m.country);
        if (price === undefined) return [];
        const margin = marginFor({
          priceMinor: price,
          priceCurrency: m.currency,
          costMinor: v.costMinor,
          costCurrency: v.costCurrency,
          taxRateBp: vatRateForProduct(m.country, taxClass),
        });
        return [{ market: m, price, margin }];
      })
    : [];
  const warnings = marginRows.filter((r) => r.margin.status === "below_floor" || r.margin.status === "loss");
  const id = v?.id ?? "new";

  const details = canWrite ? (
    <ActionForm
      action={v ? saveVariantAction : addVariantAction}
      submit={v ? "Save variant" : "Add variant"}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="productId" value={productId} />
      {v ? <input type="hidden" name="id" value={v.id} /> : null}
      {/* The figure shown now: saving without changing it keeps whatever stock there is by then. */}
      {v ? <input type="hidden" name="stockSeen" value={v.stock ?? ""} /> : null}
      {options.length > 0 ? (
        <FieldSet>
          <FieldLegend variant="label">Options</FieldLegend>
          <FieldDescription>
            Which value of each option this variant is. No two variants can have the same values.
          </FieldDescription>
          <FieldGroup className="grid gap-4 sm:grid-cols-3">
            {options.map((o) => (
              <Field key={o.id}>
                <FieldLabel htmlFor={`opt-${o.id}-${id}`}>{o.name}</FieldLabel>
                <OptionSelect
                  id={`opt-${o.id}-${id}`}
                  name="optionValueIds"
                  defaultValue={valueIds[o.id] ?? o.values[0]?.id ?? ""}
                  options={o.values.map((x) => ({ value: x.id, label: x.label }))}
                />
              </Field>
            ))}
          </FieldGroup>
        </FieldSet>
      ) : null}
      <FieldGroup className="grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor={`sku-${id}`}>SKU</FieldLabel>
          <Input
            id={`sku-${id}`}
            name="sku"
            defaultValue={v?.sku}
            required
            maxLength={64}
            className="font-mono"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`barcode-${id}`}>Barcode</FieldLabel>
          <Input
            id={`barcode-${id}`}
            name="barcode"
            inputMode="numeric"
            defaultValue={v?.barcode ?? ""}
            className="font-mono"
          />
          <FieldDescription>EAN, UPC or GTIN. Empty: none.</FieldDescription>
        </Field>
        {options.length === 0 ? (
          <Field>
            <FieldLabel htmlFor={`title-${id}`}>Name</FieldLabel>
            <Input id={`title-${id}`} name="title" defaultValue={v?.title ?? ""} maxLength={80} />
            <FieldDescription>Empty if there is only one. Add options to offer choices.</FieldDescription>
          </Field>
        ) : (
          <input type="hidden" name="title" value="" />
        )}
        <Field>
          <FieldLabel id={`image-${id}`}>Photo</FieldLabel>
          <PhotoChoice
            labelledBy={`image-${id}`}
            name="imageSrc"
            defaultValue={v?.imageSrc ?? ""}
            photos={photos}
            noneLabel={options.length > 0 ? "From its option values" : "The product's first photo"}
          />
          <FieldDescription>Shown when a customer picks this variant.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`stock-${id}`}>Available (default location)</FieldLabel>
          <Input
            id={`stock-${id}`}
            name="stock"
            inputMode="numeric"
            pattern="[0-9]*"
            defaultValue={v?.stock ?? ""}
          />
          <FieldDescription>
            Units available to sell, recorded as a count at the default location. Empty: not counted. Other
            locations are managed under Inventory.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`weight-${id}`}>Weight (g)</FieldLabel>
          <Input
            id={`weight-${id}`}
            name="weightGrams"
            inputMode="numeric"
            pattern="[0-9]*"
            defaultValue={v?.weightGrams ?? ""}
          />
          <FieldDescription>One unit, packed. For shipping labels. Empty: not known.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`cost-${id}`}>Cost (minor units)</FieldLabel>
          <Input
            id={`cost-${id}`}
            name="costMinor"
            inputMode="numeric"
            pattern="[0-9]*"
            defaultValue={v?.costMinor ?? ""}
          />
          <FieldDescription>
            {v?.costMinor != null && v.costCurrency
              ? `Shows as ${displayMinor(v.costMinor, v.costCurrency)}`
              : "What one costs you. Optional: used for margin."}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`costCurrency-${id}`}>Cost currency</FieldLabel>
          <OptionSelect
            id={`costCurrency-${id}`}
            name="costCurrency"
            defaultValue={v?.costCurrency ?? ""}
            options={[
              { value: "", label: "None" },
              ...Object.keys(CURRENCIES).map((c) => ({ value: c, label: c })),
            ]}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`position-${id}`}>Position</FieldLabel>
          <Input
            id={`position-${id}`}
            name="position"
            type="number"
            min={0}
            max={9999}
            defaultValue={v?.position ?? position ?? 0}
          />
          <FieldDescription>Lowest first.</FieldDescription>
        </Field>
        <Field orientation="horizontal" className="self-end pb-2">
          <Checkbox id={`active-${id}`} name="active" defaultChecked={v?.active ?? true} />
          <FieldLabel htmlFor={`active-${id}`}>Active (on sale)</FieldLabel>
        </Field>
      </FieldGroup>
    </ActionForm>
  ) : (
    <p className="text-sm">
      {v?.sku} {v?.barcode ? `· barcode ${v.barcode}` : ""} {v?.active ? "" : "· inactive"}
    </p>
  );

  return (
    <div className="flex flex-col gap-4">
      {warnings.length > 0 ? (
        <Alert>
          Margin warning:{" "}
          {warnings.map((w) => `${w.market.name} (${marginLabel(w.margin.status)})`).join("; ")}.
        </Alert>
      ) : null}

      <Section title={v ? "Variant" : "New variant"}>{details}</Section>

      {v ? (
        <Section
          title="Prices"
          description="Whole minor units (3900 is 39.00) set per market, never converted. Empty: not sold there."
        >
          {canWrite ? (
            <ActionForm action={setVariantPricesAction} submit="Save prices" className="flex flex-col gap-4">
              <input type="hidden" name="variantId" value={v.id} />
              <div className="grid gap-4 lg:grid-cols-2">
                {PRICE_MARKETS.map((m) => {
                  const row = rowFor(m.country);
                  const current = row?.amountMinor;
                  const fid = `${m.country}-${id}`;
                  return (
                    <FieldSet key={m.country} className="rounded-lg border p-3">
                      <FieldLegend variant="label">{`${m.name} (${m.currency}, minor units)`}</FieldLegend>
                      <FieldGroup className="grid gap-3 sm:grid-cols-2">
                        <Field>
                          <FieldLabel htmlFor={`price-${fid}`}>Price</FieldLabel>
                          <Input
                            id={`price-${fid}`}
                            name={m.country}
                            inputMode="numeric"
                            pattern="[0-9]*"
                            defaultValue={current ?? ""}
                            placeholder="empty = not sold"
                            className="tabular-nums"
                          />
                          <FieldDescription>
                            {current === undefined
                              ? "Not sold here"
                              : `Shows as ${displayMinor(current, m.currency)}`}
                          </FieldDescription>
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`sale-${fid}`}>Sale price</FieldLabel>
                          <Input
                            id={`sale-${fid}`}
                            name={`${m.country}_sale`}
                            inputMode="numeric"
                            pattern="[0-9]*"
                            defaultValue={row?.saleAmountMinor ?? ""}
                            placeholder="empty = no sale"
                            className="tabular-nums"
                          />
                          <FieldDescription>
                            {row?.saleAmountMinor != null
                              ? `Shows as ${displayMinor(row.saleAmountMinor, m.currency)}${
                                  saleIsOn(row, now)
                                    ? " (on now)"
                                    : row.saleStartsAt && now < row.saleStartsAt
                                      ? ` (from ${dateTime(row.saleStartsAt)})`
                                      : " (ended)"
                                }`
                              : "Below the price."}
                          </FieldDescription>
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`starts-${fid}`}>Sale starts</FieldLabel>
                          <Input
                            id={`starts-${fid}`}
                            name={`${m.country}_saleStarts`}
                            type="datetime-local"
                            defaultValue={row?.saleStartsAt ? utcToShopLocal(row.saleStartsAt) : ""}
                          />
                          <FieldDescription>Empty: straight away.</FieldDescription>
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`ends-${fid}`}>Sale ends</FieldLabel>
                          <Input
                            id={`ends-${fid}`}
                            name={`${m.country}_saleEnds`}
                            type="datetime-local"
                            defaultValue={row?.saleEndsAt ? utcToShopLocal(row.saleEndsAt) : ""}
                          />
                          <FieldDescription>Empty: until you end it.</FieldDescription>
                        </Field>
                      </FieldGroup>
                    </FieldSet>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">
                Times are in the shop&apos;s time zone ({shop.timeZone}). In EU markets the shop shows, as the
                price before the sale, the lowest price of the 30 days before it started.
              </p>
            </ActionForm>
          ) : (
            <p className="text-sm">
              {PRICE_MARKETS.map((m) => {
                const p = priceFor(m.country);
                return `${m.name}: ${p === undefined ? "not sold" : displayMinor(p, m.currency)}`;
              }).join("  |  ")}
            </p>
          )}
        </Section>
      ) : null}

      {v && v.costMinor !== null ? (
        <Section
          title="Margin by market"
          description="Margin floor 30% of net revenue. Delivery is charged separately and isn't included."
          flush
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Market</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Net of VAT</TableHead>
                <TableHead className="pr-4">Margin</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {marginRows.map((r) => (
                <TableRow key={r.market.country}>
                  <TableCell className="pl-4">{r.market.name}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {displayMinor(r.price, r.market.currency)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.margin.netMinor != null ? displayMinor(r.margin.netMinor, r.market.currency) : ""}
                  </TableCell>
                  <TableCell className="pr-4">
                    <Badge tone={marginTone(r.margin)}>
                      {r.margin.marginBp != null ? `${displayBp(r.margin.marginBp)} ` : ""}
                      {marginLabel(r.margin.status)}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
              {marginRows.length === 0 ? (
                <TableRow>
                  <TableCell className="pl-4 text-muted-foreground" colSpan={4}>
                    Set a price to see margin.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </Section>
      ) : null}

      {v && levels !== null && v.stock !== null ? (
        <Section
          title="Stock by location"
          action={
            <Link href={`/admin/inventory/${v.id}`} className="text-sm font-medium hover:underline">
              Inventory history
            </Link>
          }
          flush
        >
          {levels.length === 0 ? (
            <p className="px-4 pb-3 text-sm text-muted-foreground">No stock at any location yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Location</TableHead>
                  <TableHead className="text-right">Committed</TableHead>
                  <TableHead className="text-right">Held back</TableHead>
                  <TableHead className="text-right">Available</TableHead>
                  <TableHead className="pr-4 text-right">On hand</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {levels.map((l) => (
                  <TableRow key={l.locationId}>
                    <TableCell className="pl-4">
                      {l.locationName}
                      {l.sellsOnline ? null : (
                        <span className="ml-2 text-xs text-muted-foreground">not sold online</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{l.committed}</TableCell>
                    <TableCell className="text-right tabular-nums">{l.heldBack}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {Math.max(l.onHand - l.committed - l.heldBack, 0)}
                    </TableCell>
                    <TableCell className="pr-4 text-right tabular-nums">{l.onHand}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>
      ) : null}
    </div>
  );
}
