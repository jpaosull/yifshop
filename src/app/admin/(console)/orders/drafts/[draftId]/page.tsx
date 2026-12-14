import { SearchIcon } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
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
import { TableCell, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  checkDraftForPayment,
  DRAFT_LINK_DAYS,
  draftCart,
  draftInUse,
  draftProduct,
  getDraft,
  OUTSIDE_PAYMENT_METHODS,
  priceDraft,
  priceProblem,
  searchDraftProducts,
} from "@/lib/admin-data/drafts";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { describeAnswers, fieldMaxLength, fieldName } from "@/lib/cart/personalisation";
import { lineTitle } from "@/lib/catalog";
import { displayMinor } from "@/lib/catalog/pricing";
import { DISCOUNT_MESSAGES } from "@/lib/checkout/discounts";
import { checkoutFulfilmentOptions, type DueView } from "@/lib/checkout/fulfilment-options";
import { lineProblemMessage } from "@/lib/checkout/pricing";
import { getDb } from "@/lib/db";
import { getGiftSettings } from "@/lib/gifts/settings";
import { marketForKey } from "@/lib/markets";
import { ActionForm } from "../../../_components/action-form";
import { Badge, DescriptionList, IndexTable, Page, PageColumns, Section, sp } from "../../../_components/ui";
import { OptionSelect } from "../../../catalogue/option-select";
import {
  addDraftLineAction,
  deleteDraftAction,
  markDraftPaidAction,
  removeStaffDiscountAction,
  sendDraftLinkAction,
  setDraftDiscountCodeAction,
  setDraftLineAction,
  setStaffDiscountAction,
  updateDraftCustomerAction,
  updateDraftDeliveryAction,
} from "../actions";
import { PaymentLinkForm } from "./payment-link-form";

export const instant = false;

/** "2026-12-20" or "2026-12-20/<slot>" options for one select, from what checkout would offer. */
function dueOptions(due: DueView) {
  return due.dates.flatMap((d) =>
    d.slots.length > 0
      ? d.slots.map((s) => ({ value: `${d.date}/${s.id}`, label: `${d.label}, ${s.label}` }))
      : [{ value: d.date, label: d.label }],
  );
}

export default async function DraftPage({
  params,
  searchParams,
}: PageProps<"/admin/orders/drafts/[draftId]">) {
  const { admin } = await requireAdmin("orders:create");
  const { draftId } = await params;
  const query = await searchParams;
  const db = getDb();
  const data = await getDraft(db, draftId);
  if (!data) notFound();
  const { draft: d, cart, lines, staffDiscount } = data;
  // Finished: the draft is now an order.
  if (cart.convertedOrderId) redirect(`/admin/orders/${cart.convertedOrderId}`);
  const market = marketForKey(d.market);
  if (!market) notFound();
  const fmt = (minor: number) => displayMinor(minor, cart.currency);

  const priced = lines.length > 0 ? await priceDraft(db, d, cart) : null;
  const problems = new Map(
    priced && !priced.ok && priced.reason === "lines" ? priced.problems.map((p) => [p.lineId, p]) : [],
  );
  const quote = priced?.ok ? priced.quote : null;
  const ready = quote ? await checkDraftForPayment(db, d, cart) : null;
  const options = quote
    ? await checkoutFulfilmentOptions(db, {
        market,
        cart: draftCart(d, cart),
        lines: quote.lines,
        customerId: d.customerId,
      })
    : null;
  const gifts = await getGiftSettings(db, d.market);
  const shippingOptions = priced?.ok ? priced.shippingOptions : [];
  const point = options?.points.find((p) => p.id === d.collectionLocationId) ?? null;
  const due = d.fulfilmentMethod === "collection" ? point?.due : options?.delivery;

  // Adding an item: search, then the chosen product's form.
  const q = sp(query.q)?.trim().slice(0, 100) || undefined;
  const found = q ? await searchDraftProducts(db, market.key, q) : [];
  const adding = sp(query.add) ? await draftProduct(db, market, sp(query.add)!) : null;

  const inUse = await draftInUse(db, d);
  const canDiscount = can(admin.role, "discounts:write");
  const canMarkPaid = can(admin.role, "orders:mark_paid");
  const a = d.shippingAddress;
  const here = `/admin/orders/drafts/${d.id}`;

  return (
    <Page
      title={`Draft order for ${d.name}`}
      subtitle={`${market.name} · prices in ${cart.currency}. Nothing is charged or reserved until it is paid.`}
      back={{ href: "/admin/orders/drafts", label: "Draft orders" }}
      badges={
        cart.linkExpiresAt && cart.linkExpiresAt > new Date() ? (
          <Badge tone="info">Payment link sent</Badge>
        ) : d.linkOpenedAt ? (
          <Badge tone="info">Payment link opened</Badge>
        ) : d.linkSentAt ? (
          <Badge tone="warning">Payment link stopped</Badge>
        ) : (
          <Badge tone="neutral">Draft</Badge>
        )
      }
    >
      <PageColumns
        aside={
          <>
            <Section title="Customer">
              {d.customerId ? (
                <p className="mb-3 text-sm">
                  <Link href={`/admin/customers/${encodeURIComponent(d.customerId)}`} className="underline">
                    Customer account
                  </Link>
                </p>
              ) : (
                <p className="mb-3 text-sm text-muted-foreground">
                  Guest. If they have an account with this email, the order is added to it when they sign in.
                </p>
              )}
              <ActionForm action={updateDraftCustomerAction} submit="Save customer">
                <input type="hidden" name="draftId" value={d.id} />
                {d.customerId ? <input type="hidden" name="customerId" value={d.customerId} /> : null}
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="c-email">Email</FieldLabel>
                    <Input
                      id="c-email"
                      name="email"
                      type="email"
                      required
                      defaultValue={d.email}
                      readOnly={Boolean(d.customerId)}
                      className={d.customerId ? "bg-muted" : undefined}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="c-name">Name</FieldLabel>
                    <Input id="c-name" name="name" required maxLength={100} defaultValue={d.name} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="c-phone">Phone</FieldLabel>
                    <Input id="c-phone" name="phone" type="tel" maxLength={32} defaultValue={d.phone ?? ""} />
                  </Field>
                </FieldGroup>
              </ActionForm>
            </Section>

            <Section
              title="Discount"
              description="One discount per order: a code the customer gave, or a staff discount."
            >
              <div className="flex flex-col gap-4">
                {d.staffDiscountRemovedAt && !staffDiscount ? (
                  <p role="status" className="text-sm text-destructive">
                    The staff discount was taken off because the items changed. Someone who can give discounts
                    can add it again.
                  </p>
                ) : null}
                {staffDiscount ? (
                  <div className="flex flex-col gap-2 text-sm">
                    <p>
                      Staff discount{" "}
                      <strong>
                        {staffDiscount.kind === "percent"
                          ? `${(staffDiscount.percentBp ?? 0) / 100}% off`
                          : `${fmt(staffDiscount.amountMinor ?? 0)} off`}
                      </strong>{" "}
                      ({staffDiscount.code}): {d.staffDiscountReason}
                    </p>
                    {staffDiscount.kind === "percent" && staffDiscount.maxAmountMinor !== null ? (
                      <p className="text-muted-foreground">
                        At most {fmt(staffDiscount.maxAmountMinor)}, the amount approved for the items then.
                        Replace it to work it out again.
                      </p>
                    ) : null}
                    {!canDiscount ? (
                      <p className="text-muted-foreground">
                        Changing the items takes it off, as you can&apos;t give discounts.
                      </p>
                    ) : null}
                    {canDiscount ? (
                      <ActionForm action={removeStaffDiscountAction} submit="Remove staff discount">
                        <input type="hidden" name="draftId" value={d.id} />
                      </ActionForm>
                    ) : null}
                  </div>
                ) : (
                  <ActionForm action={setDraftDiscountCodeAction} submit="Apply code">
                    <input type="hidden" name="draftId" value={d.id} />
                    <Field>
                      <FieldLabel htmlFor="d-code">Discount code</FieldLabel>
                      <Input id="d-code" name="code" maxLength={64} defaultValue={d.discountCode ?? ""} />
                      <FieldDescription>Empty removes it. The code's own rules apply.</FieldDescription>
                    </Field>
                  </ActionForm>
                )}
                {canDiscount ? (
                  <ActionForm
                    action={setStaffDiscountAction}
                    submit={staffDiscount ? "Replace staff discount" : "Add staff discount"}
                  >
                    <input type="hidden" name="draftId" value={d.id} />
                    <FieldGroup>
                      <Field>
                        <FieldLabel htmlFor="s-kind">Staff discount</FieldLabel>
                        <OptionSelect
                          id="s-kind"
                          name="kind"
                          defaultValue="percent"
                          options={[
                            { value: "percent", label: "Percent off" },
                            { value: "fixed", label: `Amount off (${cart.currency})` },
                          ]}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="s-percent">Percent</FieldLabel>
                        <Input id="s-percent" name="percent" inputMode="decimal" placeholder="10" />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="s-amount">Amount off (minor units)</FieldLabel>
                        <Input
                          id="s-amount"
                          name="amountMinor"
                          inputMode="numeric"
                          placeholder="500 for 5.00"
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="s-reason">Reason</FieldLabel>
                        <Input id="s-reason" name="reason" required maxLength={200} />
                        <FieldDescription>
                          Shown on the draft and the discount. No personal details.
                        </FieldDescription>
                      </Field>
                    </FieldGroup>
                  </ActionForm>
                ) : null}
              </div>
            </Section>

            <Section title="Finish">
              <div className="flex flex-col gap-6">
                <div className="flex flex-col gap-2">
                  <h3 className="text-sm font-semibold">Send a payment link</h3>
                  <p className="text-sm text-muted-foreground">
                    The customer opens the order at checkout, already filled in, and pays there with every
                    normal check. The link opens once, works for {DRAFT_LINK_DAYS} days and stops if you
                    change the draft. Sending a new one stops the last.
                  </p>
                  <PaymentLinkForm
                    action={sendDraftLinkAction}
                    draftId={d.id}
                    email={d.email}
                    sent={d.linkSentAt !== null}
                  />
                </div>
                {canMarkPaid ? (
                  <div className="flex flex-col gap-2">
                    <h3 className="text-sm font-semibold">Mark as paid</h3>
                    {ready?.ok ? (
                      <ActionForm
                        action={markDraftPaidAction}
                        submit={`Mark ${fmt(ready.quote.totalMinor)} as paid`}
                        confirm="The order is made now and its stock reserved. Only do this once the money is taken."
                      >
                        <input type="hidden" name="draftId" value={d.id} />
                        <input type="hidden" name="expectedTotalMinor" value={ready.quote.totalMinor} />
                        <input type="hidden" name="expectedCurrency" value={ready.quote.currency} />
                        <FieldGroup>
                          <Field>
                            <FieldLabel htmlFor="p-method">Paid by</FieldLabel>
                            <OptionSelect
                              id="p-method"
                              name="method"
                              defaultValue="card_terminal"
                              options={Object.entries(OUTSIDE_PAYMENT_METHODS).map(([value, label]) => ({
                                value,
                                label,
                              }))}
                            />
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="p-ref">Reference</FieldLabel>
                            <Input id="p-ref" name="reference" maxLength={100} />
                            <FieldDescription>
                              A receipt or transfer reference, to find it later. No personal details.
                            </FieldDescription>
                          </Field>
                          <Field orientation="horizontal">
                            <Checkbox id="p-noemail" name="noEmail" />
                            <FieldLabel htmlFor="p-noemail">
                              Don&apos;t email the customer a confirmation
                            </FieldLabel>
                          </Field>
                        </FieldGroup>
                      </ActionForm>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {ready ? ready.message : "Add items first."}
                      </p>
                    )}
                  </div>
                ) : null}
                {inUse ? (
                  <p className="text-sm text-muted-foreground">{inUse}.</p>
                ) : (
                  <ActionForm
                    action={deleteDraftAction}
                    submit="Delete draft"
                    danger
                    confirm="Delete this draft? Any payment link stops working."
                  >
                    <input type="hidden" name="draftId" value={d.id} />
                  </ActionForm>
                )}
              </div>
            </Section>
          </>
        }
      >
        <IndexTable
          headings={["Item", { label: "Price", align: "end" }, "Quantity", ""]}
          empty={{ title: "No items yet", description: "Find a product below to add it." }}
        >
          {lines.map((l) => {
            const ql = quote?.lines.find((x) => x.id === l.id);
            const problem = problems.get(l.id);
            return (
              <TableRow key={l.id}>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    <span className="font-semibold">{lineTitle(l.title, l.variantTitle)}</span>
                    <span className="text-xs text-muted-foreground">{l.sku}</span>
                    {describeAnswers(l.fields, l.personalisation, market).map((x) => (
                      <span key={x.key} className="text-xs">
                        {x.label}: {x.value}
                      </span>
                    ))}
                    {problem ? (
                      <span className="text-xs text-destructive">{lineProblemMessage(problem)}</span>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {ql ? fmt(ql.lineSubtotalMinor) : ""}
                </TableCell>
                <TableCell>
                  <ActionForm action={setDraftLineAction} submit="Update" className="flex items-center gap-2">
                    <input type="hidden" name="draftId" value={d.id} />
                    <input type="hidden" name="lineId" value={l.id} />
                    <Input
                      name="quantity"
                      type="number"
                      min={0}
                      max={10}
                      defaultValue={l.quantity}
                      aria-label="Quantity (0 removes it)"
                      className="w-20"
                    />
                  </ActionForm>
                </TableCell>
                <TableCell />
              </TableRow>
            );
          })}
        </IndexTable>

        <Section title="Add an item">
          <div className="flex flex-col gap-4">
            <form action={here} className="flex max-w-md gap-2">
              <Input
                name="q"
                defaultValue={q}
                placeholder="Product name or SKU"
                aria-label="Find a product"
              />
              <Button type="submit" variant="outline">
                <SearchIcon data-icon="inline-start" />
                Find
              </Button>
            </form>
            {q && found.length === 0 ? (
              <p className="text-sm text-muted-foreground">No products match.</p>
            ) : null}
            {found.length > 0 ? (
              <ul className="flex flex-col divide-y rounded-lg border">
                {found.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span>
                      <span className="font-semibold">{p.title}</span>{" "}
                      <span className="text-muted-foreground">
                        {p.variants
                          .map((v) => (v.price ? fmt(v.price.amountMinor) : "not sold here"))
                          .filter((x, i, all) => all.indexOf(x) === i)
                          .join(" / ")}
                      </span>
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      nativeButton={false}
                      render={<Link href={`${here}?add=${p.id}`} />}
                    >
                      Choose
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            {adding ? (
              <ActionForm action={addDraftLineAction} submit={`Add ${adding.title}`}>
                <input type="hidden" name="draftId" value={d.id} />
                <input type="hidden" name="productId" value={adding.id} />
                <FieldGroup className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="a-variant">Option</FieldLabel>
                    <OptionSelect
                      id="a-variant"
                      name="variantId"
                      defaultValue={adding.variants.find((v) => v.price)?.id ?? adding.variants[0]?.id ?? ""}
                      options={adding.variants.map((v) => ({
                        value: v.id,
                        label: `${v.title || v.sku}: ${v.price ? fmt(v.price.amountMinor) : "not sold here"}${v.stock !== null ? ` (${v.stock} in stock)` : ""}`,
                      }))}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="a-qty">Quantity</FieldLabel>
                    <Input
                      id="a-qty"
                      name="quantity"
                      type="number"
                      min={1}
                      max={10}
                      defaultValue={1}
                      required
                    />
                  </Field>
                  {adding.fields.map((f) => (
                    <Field key={f.key}>
                      <FieldLabel htmlFor={`a-${f.key}`}>
                        {f.label}
                        {f.required ? "" : " (optional)"}
                      </FieldLabel>
                      {f.type === "textarea" ? (
                        <Textarea
                          id={`a-${f.key}`}
                          name={fieldName(f.key)}
                          maxLength={fieldMaxLength(f)}
                          required={f.required}
                        />
                      ) : f.type === "select" ? (
                        <OptionSelect
                          id={`a-${f.key}`}
                          name={fieldName(f.key)}
                          defaultValue={f.options?.[0] ?? ""}
                          options={[
                            ...(f.required ? [] : [{ value: "", label: "None" }]),
                            ...(f.options ?? []).map((o) => ({ value: o, label: o })),
                          ]}
                        />
                      ) : (
                        <Input
                          id={`a-${f.key}`}
                          name={fieldName(f.key)}
                          type={f.type === "date" ? "date" : "text"}
                          maxLength={f.type === "text" ? fieldMaxLength(f) : undefined}
                          required={f.required}
                        />
                      )}
                      {f.help ? <FieldDescription>{f.help}</FieldDescription> : null}
                    </Field>
                  ))}
                </FieldGroup>
              </ActionForm>
            ) : null}
          </div>
        </Section>

        <Section
          title="Delivery"
          description="What checkout would offer for this order. Save, then choose a date if the method has them."
        >
          <ActionForm action={updateDraftDeliveryAction} submit="Save delivery">
            <input type="hidden" name="draftId" value={d.id} />
            <FieldGroup className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="f-method">How it arrives</FieldLabel>
                <OptionSelect
                  id="f-method"
                  name="fulfilment"
                  defaultValue={d.fulfilmentMethod}
                  options={[
                    { value: "delivery", label: "Delivery" },
                    ...((options?.points.length ?? 0) > 0
                      ? [{ value: "collection", label: "Collection" }]
                      : []),
                  ]}
                />
              </Field>
              {shippingOptions.length > 0 ? (
                <Field>
                  <FieldLabel htmlFor="f-ship">Delivery option</FieldLabel>
                  <OptionSelect
                    id="f-ship"
                    name="shippingMethod"
                    defaultValue={d.shippingMethod ?? shippingOptions[0]!.method}
                    options={shippingOptions.map((s) => ({
                      value: s.method,
                      label: `${s.method}: ${fmt(s.amountMinor)}${s.freeOverMinor !== null ? ` (free over ${fmt(s.freeOverMinor)})` : ""}`,
                    }))}
                  />
                </Field>
              ) : null}
              {(options?.points.length ?? 0) > 0 ? (
                <Field>
                  <FieldLabel htmlFor="f-point">Collection point</FieldLabel>
                  <OptionSelect
                    id="f-point"
                    name="collectionPoint"
                    defaultValue={d.collectionLocationId ?? options!.points[0]!.id}
                    options={options!.points.map((p) => ({
                      value: p.id,
                      label: `${p.name}${p.feeMinor > 0 ? `: ${fmt(p.feeMinor)}` : ": free"}`,
                    }))}
                  />
                </Field>
              ) : null}
              {due && due.choice !== "off" && due.dates.length > 0 ? (
                <Field>
                  <FieldLabel htmlFor="f-due">
                    {d.fulfilmentMethod === "collection" ? "Collection" : "Delivery"} day
                    {due.choice === "optional" ? " (optional)" : ""}
                  </FieldLabel>
                  <OptionSelect
                    id="f-due"
                    name="due"
                    defaultValue={d.dueDate ? (d.dueSlotId ? `${d.dueDate}/${d.dueSlotId}` : d.dueDate) : ""}
                    options={[
                      ...(due.choice === "optional" ? [{ value: "", label: "No particular day" }] : []),
                      ...(due.choice === "required" && !d.dueDate
                        ? [{ value: "", label: "Choose a day" }]
                        : []),
                      ...dueOptions(due),
                    ]}
                  />
                </Field>
              ) : null}
            </FieldGroup>
            <FieldSet>
              <FieldLegend variant="label">Delivery address</FieldLegend>
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="f-recipient">Name</FieldLabel>
                  <Input id="f-recipient" name="recipient" maxLength={100} defaultValue={a?.name ?? d.name} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="f-country">Country code</FieldLabel>
                  <Input
                    id="f-country"
                    name="country"
                    maxLength={2}
                    defaultValue={a?.country ?? (market.shipTo.length === 1 ? market.shipTo[0] : "")}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="f-line1">Address line 1</FieldLabel>
                  <Input id="f-line1" name="line1" maxLength={120} defaultValue={a?.line1 ?? ""} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="f-line2">Address line 2</FieldLabel>
                  <Input id="f-line2" name="line2" maxLength={120} defaultValue={a?.line2 ?? ""} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="f-city">Town or city</FieldLabel>
                  <Input id="f-city" name="city" maxLength={80} defaultValue={a?.city ?? ""} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="f-region">County, state or region</FieldLabel>
                  <Input id="f-region" name="region" maxLength={80} defaultValue={a?.region ?? ""} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="f-postcode">Postcode</FieldLabel>
                  <Input
                    id="f-postcode"
                    name="postalCode"
                    maxLength={16}
                    defaultValue={a?.postalCode ?? ""}
                  />
                </Field>
              </FieldGroup>
            </FieldSet>
            {gifts.enabled ? (
              <FieldSet>
                <FieldLegend variant="label">Gift</FieldLegend>
                <FieldGroup>
                  <Field orientation="horizontal">
                    <Checkbox id="g-gift" name="gift" defaultChecked={d.gift} />
                    <FieldLabel htmlFor="g-gift">This is a gift</FieldLabel>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="g-message">Gift message</FieldLabel>
                    <Textarea
                      id="g-message"
                      name="giftMessage"
                      rows={2}
                      maxLength={300}
                      defaultValue={d.giftMessage ?? ""}
                    />
                  </Field>
                  {gifts.wrapMinor !== null ? (
                    <Field orientation="horizontal">
                      <Checkbox id="g-wrap" name="giftWrap" defaultChecked={d.giftWrap} />
                      <FieldLabel htmlFor="g-wrap">
                        Gift wrap ({gifts.wrapMinor === 0 ? "free" : fmt(gifts.wrapMinor)})
                      </FieldLabel>
                    </Field>
                  ) : null}
                  <Field orientation="horizontal">
                    <Checkbox id="g-receipt" name="giftReceipt" defaultChecked={d.giftReceipt} />
                    <FieldLabel htmlFor="g-receipt">Gift receipt (no prices on the packing slip)</FieldLabel>
                  </Field>
                </FieldGroup>
              </FieldSet>
            ) : null}
          </ActionForm>
        </Section>

        <Section
          title="Totals"
          description="Worked out by the shop's checkout, exactly as the customer would see them."
        >
          {quote ? (
            <DescriptionList
              items={[
                { term: "Items", description: fmt(quote.subtotalMinor) },
                ...(quote.discountMinor > 0
                  ? [
                      {
                        term: `Discount${quote.discount ? ` (${quote.discount.code})` : ""}`,
                        description: `-${fmt(quote.discountMinor)}`,
                      },
                    ]
                  : []),
                ...(quote.shipping
                  ? [
                      {
                        term: quote.discount?.freeShipping
                          ? `Free delivery (${quote.discount.code})`
                          : quote.shipping.method === "collection"
                            ? "Collection"
                            : `Delivery (${quote.shipping.method})`,
                        description: fmt(quote.shipping.amountMinor),
                      },
                    ]
                  : []),
                ...(quote.giftWrap
                  ? [{ term: "Gift wrap", description: fmt(quote.giftWrap.amountMinor) }]
                  : []),
                {
                  term: quote.taxInclusive ? "Tax included" : "Tax",
                  description: fmt(quote.taxMinor),
                },
                { term: "Total", description: <strong>{fmt(quote.totalMinor)}</strong> },
              ]}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {priced && !priced.ok ? priceProblem(priced) : "Add an item to see the totals."}
            </p>
          )}
          {priced?.ok && d.discountCode && priced.discountError ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {DISCOUNT_MESSAGES[priced.discountError]}
            </p>
          ) : null}
        </Section>
      </PageColumns>
    </Page>
  );
}
