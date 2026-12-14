"use client";
/**
 * The buy box on a product: the price, stock and pickers of the variant chosen (VariantContext), the fields
 * the product asks the customer to fill in, a quantity and the button. While the chosen variant is sold
 * out, the button gives way to "Notify me when it's back".
 *
 * The browser sends only the product slug, a variant id, a quantity and the answers. The server checks the
 * product is live, the variant belongs to it, is priced for this market and in stock, and every answer
 * against the product's own fields. Prices shown here are display only; the cart re-reads them. Without
 * JavaScript the form posts the variant the server chose from the URL.
 */
import Link from "next/link";
import { useActionState, useEffect, useId, useMemo, useState } from "react";
import { Price } from "@/components/catalog/Price";
import { useVariant } from "@/components/catalog/VariantContext";
import { VariantPicker } from "@/components/catalog/VariantPicker";
import { ExpressCheckout } from "@/components/checkout/ExpressCheckout";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import type { ProductField } from "@/db";
import { type AddToCartState, addToCartAction } from "@/lib/cart/actions";
import { fieldMaxLength, fieldName, MAX_QUANTITY } from "@/lib/cart/limits";
import { backorderLabel } from "@/lib/catalog/availability";
import type { Selection, ShopOption, ShopVariant } from "@/lib/catalog/variant-select";
import type { ExpressRate } from "@/lib/checkout/express";
import { formatMoney, MARKETS, type Market, type MarketCode, marketPath } from "@/lib/markets";
import {
  intervalKey,
  intervalLabel,
  intervalPhrase,
  parseIntervalKey,
  percentLabel,
  type SubscribeOffer,
  subscribePriceMinor,
} from "@/lib/subscriptions/plan";
import { cn } from "@/lib/utils";
import { shop } from "@/shop.config";
import { BackInStockForm } from "./BackInStockForm";
import { announceCartCount } from "./cart-count-event";

// Storefront control height for Input/Textarea, and the same look for the native <select>s (Select is
// avoided here: this page is public and Base UI's Select injects inline <style>).
const controlClass = "h-12 text-base";
const selectClass =
  "h-12 w-full rounded-lg border border-input bg-background px-3 text-base outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20";

const initial: AddToCartState = { ok: false };

/** Express checkout buttons for this item, from the product page (null: not offered here). */
export type ProductExpress = { publishableKey: string; rates: ExpressRate[] };

export function AddToCartForm({
  market,
  fields,
  open,
  preorder = false,
  subscribe = null,
  turnstileSiteKey,
  express = null,
}: {
  market: MarketCode;
  fields: ProductField[];
  /** False while the shop isn't taking orders. */
  open: boolean;
  /** The product is on pre-order: the button says so. */
  preorder?: boolean;
  /** Subscribe & save, when the product offers it: the % off and the intervals to choose from. */
  subscribe?: SubscribeOffer | null;
  /** For the back-in-stock sign-up (null: no bot check, local development). */
  turnstileSiteKey: string | null;
  /** Express buttons buying this item alone (Apple Pay, Google Pay, Link). Only for a one-off purchase. */
  express?: ProductExpress | null;
}) {
  const ctx = useVariant();
  const [state, formAction, pending] = useActionState(addToCartAction, initial);
  // Held in state so what the customer typed survives a failed submit (React resets plain form fields).
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [quantity, setQuantity] = useState(1);
  const [purchase, setPurchase] = useState<"once" | "subscribe">("once");
  const [interval, setInterval] = useState(() =>
    subscribe?.intervals[0] ? intervalKey(subscribe.intervals[0]) : "",
  );
  const id = useId();

  useEffect(() => {
    if (state.status === "added" && state.itemCount !== undefined) announceCartCount(market, state.itemCount);
  }, [state, market]);

  const selected = ctx?.variant;
  if (!ctx || !selected) return null;
  const { product } = ctx;
  const m = MARKETS[market];
  const soldOut = !selected.available;
  const cartHref = marketPath(market, "/cart");
  // A sale price is for the first delivery only: renewals are the regular price less the subscribe %.
  const firstMinor = subscribe ? subscribePriceMinor(selected.price.amountMinor, subscribe.discountBp) : 0;
  const renewalMinor = subscribe ? subscribePriceMinor(selected.price.regularMinor, subscribe.discountBp) : 0;
  const chosenInterval = parseIntervalKey(interval) ?? subscribe?.intervals[0] ?? null;
  const stock = !selected.inStock
    ? "Sold out"
    : selected.backorder
      ? backorderLabel(selected.backorderExpected)
      : selected.stockToShow !== null
        ? `Only ${selected.stockToShow} left`
        : null;
  // Purchase limits (src/lib/selling): the quantity picker never offers more than one order may take.
  const limits = [selected.limitPerOrder, selected.limitPerCustomer].filter(Boolean).join(" · ");
  const maxQuantity = Math.min(MAX_QUANTITY, selected.maxPerOrder ?? MAX_QUANTITY);

  return (
    <div className="flex flex-col gap-6">
      {/* The chosen variant's price (sale price, was-price, saving), stock and SKU. */}
      <div className="flex flex-col gap-2">
        <Price price={selected.price} market={m} size="lg" detail />
        {stock || (selected.sku && product.options.length > 0) ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {stock ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 font-semibold",
                  selected.inStock ? "text-foreground" : "text-muted-foreground",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 rounded-full",
                    selected.inStock ? "bg-primary" : "bg-muted-foreground",
                  )}
                />
                {stock}
              </span>
            ) : null}
            {product.options.length > 0 ? (
              <span className="text-muted-foreground">SKU {selected.sku}</span>
            ) : null}
          </p>
        ) : null}
        {limits ? <p className="text-sm text-muted-foreground">{limits}</p> : null}
      </div>

      <VariantPicker />

      {/* What a screen reader hears after a pick: the variant, its price and stock, and what else moved. */}
      <p role="status" aria-live="polite" className="sr-only">
        {ctx.picks > 0 ? announce(product.options, ctx.selection, ctx.moved, selected, m, stock) : ""}
      </p>

      {soldOut && open ? (
        <BackInStockForm
          key={selected.id}
          country={m.key}
          productSlug={product.slug}
          productTitle={product.title}
          variant={{ id: selected.id, title: selected.title }}
          turnstileSiteKey={turnstileSiteKey}
        />
      ) : (
        <form action={formAction} className="flex flex-col gap-5">
          <input type="hidden" name="market" value={market} />
          <input type="hidden" name="productSlug" value={product.slug} />
          <input type="hidden" name="variantId" value={selected.id} />

          <FieldGroup className="gap-5">
            {subscribe ? (
              <FieldSet>
                <FieldLegend>How would you like it?</FieldLegend>
                <RadioGroup
                  name="purchase"
                  value={purchase}
                  onValueChange={(v) => setPurchase(v === "subscribe" ? "subscribe" : "once")}
                  className="grid gap-2"
                >
                  <FieldLabel
                    htmlFor={`${id}-once`}
                    className="cursor-pointer rounded-xl border border-input has-data-checked:border-primary"
                  >
                    <Field orientation="horizontal" className="items-center justify-between gap-3 p-4">
                      <span className="flex items-center gap-3">
                        <RadioGroupItem id={`${id}-once`} value="once" />
                        <span className="text-base font-semibold">One-time purchase</span>
                      </span>
                      <span className="text-base tabular-nums">
                        {formatMoney(selected.price.amountMinor, m)}
                      </span>
                    </Field>
                  </FieldLabel>
                  <FieldLabel
                    htmlFor={`${id}-subscribe`}
                    className="cursor-pointer rounded-xl border border-input has-data-checked:border-primary"
                  >
                    <Field orientation="horizontal" className="items-center justify-between gap-3 p-4">
                      <span className="flex items-center gap-3">
                        <RadioGroupItem id={`${id}-subscribe`} value="subscribe" />
                        <span className="flex flex-col">
                          <span className="text-base font-semibold">
                            Subscribe &amp; save {percentLabel(subscribe.discountBp)}
                          </span>
                          {renewalMinor !== firstMinor && chosenInterval ? (
                            <span className="text-sm text-muted-foreground">
                              Sale price on the first delivery, then {formatMoney(renewalMinor, m)}{" "}
                              {intervalPhrase(chosenInterval)}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      <span className="flex items-baseline gap-2 text-base tabular-nums">
                        <span className="font-semibold">{formatMoney(firstMinor, m)}</span>
                        {subscribe.discountBp > 0 ? (
                          <s className="text-sm text-muted-foreground">
                            {formatMoney(selected.price.amountMinor, m)}
                          </s>
                        ) : null}
                      </span>
                    </Field>
                  </FieldLabel>
                </RadioGroup>
                <Field className={cn("gap-1.5", purchase === "subscribe" ? null : "hidden")}>
                  <FieldLabel htmlFor={`${id}-interval`} className="text-base font-semibold">
                    Deliver
                  </FieldLabel>
                  <select
                    id={`${id}-interval`}
                    name="interval"
                    value={interval}
                    onChange={(e) => setInterval(e.target.value)}
                    className={selectClass}
                  >
                    {subscribe.intervals.map((o) => (
                      <option key={intervalKey(o)} value={intervalKey(o)}>
                        {intervalLabel(o)}
                      </option>
                    ))}
                  </select>
                  <FieldDescription>
                    The first delivery is paid now, then each one as it comes. Skip, pause or cancel any time
                    from your account. You&apos;ll need to sign in at checkout.
                  </FieldDescription>
                </Field>
              </FieldSet>
            ) : null}

            {fields.map((f) => {
              const name = fieldName(f.key);
              const inputId = `${id}-${f.key}`;
              const error = state.fieldErrors?.[name]?.[0];
              const common = {
                id: inputId,
                name,
                required: f.required,
                value: answers[f.key] ?? "",
                "aria-invalid": error ? true : undefined,
                "aria-describedby": error ? `${inputId}-err` : f.help ? `${inputId}-help` : undefined,
              } as const;
              const set = (value: string) => setAnswers((a) => ({ ...a, [f.key]: value }));
              return (
                <Field key={f.key} data-invalid={error ? true : undefined} className="gap-1.5">
                  <FieldLabel htmlFor={inputId} className="text-base font-semibold">
                    {f.label}
                    {f.required ? null : (
                      <span className="font-normal text-muted-foreground"> (optional)</span>
                    )}
                  </FieldLabel>
                  {f.type === "textarea" ? (
                    <Textarea
                      {...common}
                      rows={3}
                      maxLength={fieldMaxLength(f)}
                      onChange={(e) => set(e.target.value)}
                      className="text-base"
                    />
                  ) : f.type === "select" ? (
                    <select {...common} onChange={(e) => set(e.target.value)} className={selectClass}>
                      <option value="">Choose…</option>
                      {(f.options ?? []).map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  ) : f.type === "date" ? (
                    // The browser's own date picker: shows the date the visitor's way, submits ISO YYYY-MM-DD.
                    <Input
                      {...common}
                      type="date"
                      onChange={(e) => set(e.target.value)}
                      className={controlClass}
                    />
                  ) : (
                    <Input
                      {...common}
                      type="text"
                      autoComplete="off"
                      maxLength={fieldMaxLength(f)}
                      onChange={(e) => set(e.target.value)}
                      className={controlClass}
                    />
                  )}
                  {f.help ? <FieldDescription id={`${inputId}-help`}>{f.help}</FieldDescription> : null}
                  {error ? (
                    <FieldError id={`${inputId}-err`} className="font-semibold">
                      {error}
                    </FieldError>
                  ) : null}
                </Field>
              );
            })}
          </FieldGroup>

          <div className="flex items-end gap-3">
            <Field className="w-auto gap-1.5">
              <FieldLabel htmlFor={`${id}-qty`} className="text-base font-semibold">
                Quantity
              </FieldLabel>
              <select
                id={`${id}-qty`}
                name="quantity"
                value={Math.min(quantity, maxQuantity)}
                onChange={(e) => setQuantity(Number(e.target.value))}
                className={cn(selectClass, "w-20")}
              >
                {Array.from({ length: maxQuantity }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Field>
            <Button
              type="submit"
              size="xl"
              shape="pill"
              disabled={pending || soldOut || !open}
              className="flex-1"
            >
              {!open
                ? "Opening soon"
                : soldOut
                  ? "Sold out"
                  : pending
                    ? "Adding…"
                    : purchase === "subscribe"
                      ? "Subscribe"
                      : preorder
                        ? "Pre-order"
                        : "Add to cart"}
            </Button>
          </div>

          <div role="status" aria-live="polite" className="text-base empty:hidden">
            {state.status === "added" ? (
              <p className="font-semibold">
                {state.message}.{" "}
                <Link href={cartHref} className="underline underline-offset-4">
                  View cart{state.itemCount ? ` (${state.itemCount})` : ""}
                </Link>
              </p>
            ) : state.status === "closed" || !open ? (
              <p>
                {state.message ?? "We're opening soon."}{" "}
                <Link href={cartHref} className="font-semibold underline underline-offset-4">
                  Join the list
                </Link>
              </p>
            ) : state.status === "error" ? (
              <p className="font-semibold text-destructive">{state.message}</p>
            ) : null}
          </div>
          {express && open && !soldOut && purchase === "once" ? (
            <ProductExpressButtons
              market={market}
              express={express}
              slug={product.slug}
              variantId={selected.id}
              quantity={Math.min(quantity, maxQuantity)}
              unitMinor={selected.price.amountMinor}
            />
          ) : null}
        </form>
      )}
    </div>
  );
}

/** The express buttons for the chosen variant and quantity, with an estimate until the wallet gives an address. */
function ProductExpressButtons({
  market,
  express,
  slug,
  variantId,
  quantity,
  unitMinor,
}: {
  market: MarketCode;
  express: ProductExpress;
  slug: string;
  variantId: string;
  quantity: number;
  unitMinor: number;
}) {
  const m = MARKETS[market];
  const itemsMinor = unitMinor * quantity;
  const delivery = express.rates[0]?.amount ?? 0;
  const source = useMemo(
    () => ({ source: "product" as const, item: { slug, variantId, quantity } }),
    [slug, variantId, quantity],
  );
  const estimate = useMemo(
    () => ({
      amountMinor: itemsMinor + delivery,
      rates: express.rates,
      lineItems: [
        { name: "Items", amount: itemsMinor },
        { name: "Delivery", amount: delivery },
      ],
    }),
    [itemsMinor, delivery, express.rates],
  );
  return (
    <ExpressCheckout
      market={market}
      currency={m.currency}
      publishableKey={express.publishableKey}
      shopName={shop.name}
      countries={[...m.shipTo]}
      source={source}
      initial={estimate}
    />
  );
}

/** "M, Navy. €25.00. Only 3 left. Size changed to M." */
function announce(
  options: readonly ShopOption[],
  selection: Selection,
  moved: readonly string[],
  variant: ShopVariant,
  market: Market,
  stock: string | null,
): string {
  const now = formatMoney(variant.price.amountMinor, market);
  const price =
    variant.price.onSale && variant.price.compareAtMinor !== null
      ? `${now}, was ${formatMoney(variant.price.compareAtMinor, market)}`
      : now;
  const changed = options
    .filter((o) => moved.includes(o.name))
    .map((o) => `${o.name} changed to ${o.values.find((v) => v.id === selection[o.id])?.label ?? ""}.`);
  return [
    `${variant.options.map((p) => p.value).join(", ")}.`,
    `${price}.`,
    stock ? `${stock}.` : "",
    ...changed,
  ]
    .filter(Boolean)
    .join(" ");
}
