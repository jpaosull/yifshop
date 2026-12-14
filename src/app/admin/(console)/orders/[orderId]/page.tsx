import Link from "next/link";
import { notFound } from "next/navigation";
import { ModuleAdminOrderCards } from "@/components/modules/slots";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { listOrderNotes, ORDER_NOTE_MAX } from "@/lib/admin-data/order-notes";
import { getOrderAdmin, orderActionsFor } from "@/lib/admin-data/orders";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { describeAnswers } from "@/lib/cart/personalisation";
import { backorderLabel, preorderLabel } from "@/lib/catalog/availability";
import { displayBp, displayMinor } from "@/lib/catalog/pricing";
import { collectionPointDetails } from "@/lib/collection/points";
import { getDb } from "@/lib/db";
import { orderFulfilment } from "@/lib/fulfilment/queries";
import { DEFAULT_MARKET, MARKETS, marketForKey } from "@/lib/markets";
import { releaseDueOrders } from "@/lib/orders/release";
import { ORDER_STATUSES, type OrderStatus, orderStatusLabel } from "@/lib/orders/status";
import { notReturnable, returnReason } from "@/lib/returns/rules";
import { dueLabel } from "@/lib/scheduling/time";
import { orderLabelPanel } from "@/lib/shipping-labels/core";
import { getLabelProvider } from "@/lib/shipping-labels/registry";
import { subscriptionForOrder } from "@/lib/subscriptions/admin";
import { taxClassLabel } from "@/lib/tax/classes";
import { countryName, explainScheme } from "@/lib/tax/explain";
import { shop } from "@/shop.config";
import { ActionForm } from "../../_components/action-form";
import {
  Badge,
  DescriptionList,
  dateTime,
  Page,
  PageColumns,
  Section,
  StatusBadge,
} from "../../_components/ui";
import { OptionSelect } from "../../catalogue/option-select";
import { OrderReturnsCard } from "../../returns/_components/order-returns-card";
import {
  addOrderNoteAction,
  cancelOrderAction,
  markDeliveredAction,
  markExceptionAction,
  paymentReceivedAction,
  refundOrderAction,
  requestReplacementAction,
  resumeOrderAction,
  retryRefundAction,
  startPreparingAction,
} from "../actions";
import { CollectionCard } from "./collection-card";
import { CancelRemainingCard, ShipmentsCard, ToSendCard } from "./fulfilment-card";
import { UnownedChecks } from "./unowned-checks";

export const instant = false;

const label = (status: string, method?: "delivery" | "collection") =>
  ORDER_STATUSES.includes(status as OrderStatus)
    ? orderStatusLabel(status as OrderStatus, method)
    : status.replaceAll("_", " ");

export default async function OrderPage({ params }: PageProps<"/admin/orders/[orderId]">) {
  const { admin } = await requireAdmin("orders:read");
  const { orderId } = await params;
  const db = getDb();
  // An order whose hold has run out moves on to processing here: the shop has no background worker.
  await releaseDueOrders(db);
  const [data, notes] = await Promise.all([getOrderAdmin(db, orderId), listOrderNotes(db, orderId)]);
  if (!data) notFound();
  const { order, lines, taxLines, payments, statusLog, exceptions } = data;
  const status = order.status as OrderStatus;
  const allowed = orderActionsFor(status);
  const canUpdate = can(admin.role, "orders:update");
  const canRefund = can(admin.role, "orders:refund");
  const market = marketForKey(order.market) ?? MARKETS[DEFAULT_MARKET];
  const money = (n: number) => displayMinor(n, order.currency);
  const refundable = payments.filter((p) => p.status === "succeeded" || p.status === "partially_refunded");

  const address = order.shippingAddress
    ? [
        order.shippingAddress.name,
        order.shippingAddress.line1,
        order.shippingAddress.line2,
        order.shippingAddress.city,
        order.shippingAddress.region,
        order.shippingAddress.postalCode,
        order.shippingAddress.country,
      ].filter(Boolean)
    : [];
  const hidden = <input type="hidden" name="orderId" value={order.id} />;
  // Click and collect: the point it is collected from, and the date chosen (if any).
  const collecting = order.fulfilmentMethod === "collection";
  const point = order.collectionLocationId
    ? await collectionPointDetails(db, order.collectionLocationId)
    : null;
  const due = dueLabel({ date: order.dueDate, slotStart: order.dueSlotStart, slotEnd: order.dueSlotEnd });
  const subscriptionLinks = can(admin.role, "subscriptions:read")
    ? await subscriptionForOrder(db, order.id)
    : [];
  const renewal = subscriptionLinks.some((x) => x.kind === "renewal");
  const fulfilment = await orderFulfilment(db, order.id);
  const labels = await orderLabelPanel(db, getLabelProvider(), fulfilment.shipments, { quote: canUpdate });
  const showToSend = !["awaiting_payment", "cancelled", "refunded"].includes(status);
  // In the customer's change window: nothing can be sent until it ends or staff start preparing it.
  const held = status === "held";
  const notYet = held
    ? "In the customer's change window. Start preparing it now, or wait until the window ends."
    : status === "awaiting_checks"
      ? "Waiting for its checks to pass."
      : status === "paid"
        ? "Not ready to prepare yet."
        : null;
  const showMoreActions =
    canUpdate && (allowed.cancel || allowed.resume || allowed.markException || allowed.replacement);
  const showRefund = canUpdate && canRefund && allowed.refund && refundable.length > 0;

  return (
    <Page
      title={`Order ${order.number}`}
      back={{ href: "/admin/orders", label: "Orders" }}
      badges={
        <>
          <StatusBadge status={order.status} label={label(order.status, order.fulfilmentMethod)} />
          {collecting ? <Badge tone="info">Collection</Badge> : null}
          {due ? <Badge tone="info">Due {due}</Badge> : null}
          {subscriptionLinks.length > 0 ? (
            <Badge tone="info">{renewal ? "Subscription renewal" : "Started a subscription"}</Badge>
          ) : null}
        </>
      }
      subtitle={
        <>
          Placed {dateTime(order.placedAt)} ({order.market})
          {order.holdUntil && status === "held" ? (
            <> &middot; change window ends {dateTime(order.holdUntil)}</>
          ) : null}
        </>
      }
    >
      <PageColumns
        aside={
          <>
            <Section title="Customer">
              <DescriptionList
                items={[
                  { term: "Email", description: order.email },
                  {
                    term: "Account",
                    description: order.customerId ? (
                      <Link
                        className="font-medium hover:underline"
                        href={`/admin/customers/${order.customerId}`}
                      >
                        View customer
                      </Link>
                    ) : (
                      "Guest"
                    ),
                  },
                  { term: "Market", description: order.market },
                ]}
              />
            </Section>

            {/* The modules' cards: medicines for a pharmacist, age-restricted items (src/modules). */}
            <ModuleAdminOrderCards data={data} role={admin.role} canUpdate={canUpdate} />
            {/* Pending checks whose module was removed: staff decide them here. */}
            <UnownedChecks
              orderId={order.id}
              checks={order.checks}
              canDecide={canUpdate && status !== "cancelled" && status !== "refunded"}
            />

            {subscriptionLinks.length > 0 ? (
              <Section title={renewal ? "Subscription renewal" : "Subscriptions started"}>
                <ul className="flex flex-col gap-1 text-sm">
                  {subscriptionLinks.map((x) => (
                    <li key={x.subscriptionId}>
                      <Link
                        className="font-medium hover:underline"
                        href={`/admin/subscriptions/${x.subscriptionId}`}
                      >
                        View subscription
                      </Link>
                    </li>
                  ))}
                </ul>
                {renewal ? (
                  <p className="mt-2 text-sm text-muted-foreground">
                    Paid by Stripe Billing from the saved card. Refunds go through the Payment section as
                    usual.
                  </p>
                ) : null}
              </Section>
            ) : null}

            {collecting ? null : (
              <Section title="Ship to">
                {address.length > 0 ? (
                  <address className="flex flex-col text-sm not-italic">
                    {address.map((line, i) => (
                      // The same text can appear twice (a city and a county both "Dublin").
                      // biome-ignore lint/suspicious/noArrayIndexKey: address lines have a fixed order
                      <span key={`${i}-${line}`}>{line}</span>
                    ))}
                  </address>
                ) : (
                  <p className="text-sm text-muted-foreground">No address.</p>
                )}
              </Section>
            )}

            {order.gift ? (
              <Section
                title="Gift"
                description={
                  [
                    order.giftWrap ? "Gift wrap" : null,
                    order.giftReceipt ? "Gift receipt: the packing slip shows no prices" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || undefined
                }
              >
                {order.giftMessage ? (
                  // The customer's own words: plain text.
                  <p className="text-sm break-words whitespace-pre-line">{order.giftMessage}</p>
                ) : (
                  <p className="text-sm text-muted-foreground">No message.</p>
                )}
              </Section>
            ) : null}

            {exceptions.length > 0 ? (
              <Section
                title="Exceptions"
                action={
                  <Link href="/admin/exceptions" className="text-sm font-medium hover:underline">
                    Exceptions queue
                  </Link>
                }
              >
                <ul className="flex flex-col gap-2 text-sm">
                  {exceptions.map((e) => (
                    <li key={e.id} className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={e.status} /> {e.kind}: {e.message}
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}

            {showMoreActions || (canUpdate && !canRefund) ? (
              <Section title="More actions">
                <div className="flex flex-col gap-5">
                  {allowed.cancel ? (
                    <ActionForm
                      action={cancelOrderAction}
                      submit="Cancel order"
                      danger
                      confirm="Cancel this order?"
                    >
                      {hidden}
                      <FieldGroup>
                        <Field>
                          <FieldLabel htmlFor="cancel-reason">
                            {status === "awaiting_payment" ? "Cancel (payment never arrived)" : "Cancel"}
                          </FieldLabel>
                          <Input
                            id="cancel-reason"
                            name="reason"
                            required
                            maxLength={500}
                            placeholder="Reason"
                          />
                          <FieldDescription>
                            Only before it is shipped. Stock goes back; refund separately.
                          </FieldDescription>
                        </Field>
                      </FieldGroup>
                    </ActionForm>
                  ) : null}
                  {allowed.resume ? (
                    <ActionForm action={resumeOrderAction} submit="Problem sorted, carry on">
                      {hidden}
                      <p className="text-sm text-muted-foreground">
                        Puts the order back where it was before it was flagged.
                      </p>
                    </ActionForm>
                  ) : null}
                  {allowed.markException ? (
                    <ActionForm action={markExceptionAction} submit="Mark exception">
                      {hidden}
                      <FieldGroup>
                        <Field>
                          <FieldLabel htmlFor="exc-note">Mark as exception</FieldLabel>
                          <Input
                            id="exc-note"
                            name="note"
                            required
                            maxLength={1000}
                            placeholder="What's wrong"
                          />
                          <FieldDescription>
                            Moves the order to exception and adds it to the queue.
                          </FieldDescription>
                        </Field>
                      </FieldGroup>
                    </ActionForm>
                  ) : null}
                  {allowed.replacement ? (
                    <ActionForm action={requestReplacementAction} submit="Request replacement">
                      {hidden}
                      <FieldGroup>
                        <Field>
                          <FieldLabel htmlFor="repl-line">Send a replacement</FieldLabel>
                          <OptionSelect
                            id="repl-line"
                            name="orderLineId"
                            defaultValue=""
                            options={[
                              { value: "", label: "Every line" },
                              ...lines.map((l) => ({ value: l.id, label: l.sku })),
                            ]}
                          />
                          <FieldDescription>
                            Adds it to the exceptions queue for whoever packs orders.
                          </FieldDescription>
                        </Field>
                        <Field>
                          <Input
                            name="reason"
                            required
                            maxLength={1000}
                            placeholder="Why"
                            aria-label="Replacement reason"
                          />
                        </Field>
                      </FieldGroup>
                    </ActionForm>
                  ) : null}
                  {!canRefund ? (
                    <p className="text-xs text-muted-foreground">Refunds need an owner or staff role.</p>
                  ) : null}
                </div>
              </Section>
            ) : null}
          </>
        }
      >
        <Section title="Items" flush>
          <div className="flex flex-col divide-y">
            {lines.map((l) => {
              const answers = describeAnswers(l.fields, l.personalisation, market);
              return (
                <div key={l.id} className="flex flex-col gap-2 px-4 py-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <div className="flex flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2 font-medium">
                        {l.title}
                        {l.preorder ? <Badge tone="info">{preorderLabel(l.expected)}</Badge> : null}
                        {l.backordered > 0 ? (
                          <Badge tone="info">
                            {backorderLabel(l.backorderExpected, {
                              backordered: l.backordered,
                              quantity: l.quantity,
                            })}
                          </Badge>
                        ) : null}
                        {notReturnable(l.returnRule) ? (
                          <Badge tone="neutral">
                            Can&apos;t be returned: {returnReason(l.returnRule, l.returnNote)}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {l.sku}
                        {l.quantityFulfilled > 0 ? <> &middot; {l.quantityFulfilled} in shipments</> : null}
                        {l.quantityCancelled > 0 ? <> &middot; {l.quantityCancelled} cancelled</> : null}
                        {l.quantityReturned > 0 ? <> &middot; {l.quantityReturned} returned</> : null}
                      </div>
                    </div>
                    <div className="text-right tabular-nums">
                      {l.quantity} &times; {money(l.unitPriceMinor)}{" "}
                      <span className="font-medium">{money(l.lineTotalMinor)}</span>
                      {l.compareAtMinor !== null ? (
                        <div className="text-xs text-muted-foreground">
                          sale, was {money(l.compareAtMinor)} each
                        </div>
                      ) : null}
                      {l.discountMinor > 0 ? (
                        <div className="text-xs text-muted-foreground">discount {money(l.discountMinor)}</div>
                      ) : null}
                    </div>
                  </div>
                  {answers.length > 0 ? (
                    <DescriptionList
                      className="rounded-lg bg-muted p-3"
                      items={answers.map((a) => ({
                        term: a.label,
                        description: <span className="whitespace-pre-wrap">{a.value}</span>,
                      }))}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </Section>

        {canUpdate && allowed.paymentReceived ? (
          <Section title="Awaiting payment">
            <ActionForm
              action={paymentReceivedAction}
              submit="Payment received"
              confirm={`Mark ${money(order.totalMinor)} as received? The order will then be made ready to send.`}
            >
              {hidden}
              <p className="text-sm text-muted-foreground">
                Waiting for {money(order.totalMinor)} by {shop.offlinePayment.label.toLowerCase()}. When the
                money has arrived, mark it received: the order moves on like a card order.
              </p>
            </ActionForm>
          </Section>
        ) : null}

        {held ? (
          <Section title="Customer's change window">
            <div className="flex flex-col gap-3 text-sm">
              <p>
                {order.holdUntil
                  ? `Until ${dateTime(order.holdUntil)} the customer can fix their details or cancel this order from their order page.`
                  : "The customer can still fix their details or cancel this order from their order page."}{" "}
                It moves to being prepared by itself when the window ends; it can&rsquo;t be sent before then.
              </p>
              {canUpdate ? (
                <ActionForm
                  action={startPreparingAction}
                  submit="Start preparing now"
                  confirm="End the customer's change window now? They won't be able to change or cancel the order themselves."
                >
                  {hidden}
                </ActionForm>
              ) : null}
            </div>
          </Section>
        ) : null}

        {collecting ? (
          <CollectionCard
            orderId={order.id}
            point={point}
            name={order.collectionName}
            phone={order.collectionPhone}
            due={due}
            unsent={showToSend ? fulfilment.lines.reduce((n, l) => n + l.unsent, 0) : 0}
            canReady={canUpdate && allowed.ship}
            canCollect={canUpdate && allowed.deliver}
            notYet={canUpdate ? notYet : null}
          />
        ) : showToSend ? (
          <ToSendCard
            orderId={order.id}
            data={fulfilment}
            canUpdate={canUpdate}
            canShip={allowed.ship}
            notYet={canUpdate ? notYet : null}
          />
        ) : null}

        <ShipmentsCard orderId={order.id} data={fulfilment} canUpdate={canUpdate} labels={labels} />

        {canUpdate && allowed.deliver && !collecting ? (
          <Section title="Delivery">
            <ActionForm action={markDeliveredAction} submit="Mark as delivered">
              {hidden}
              <p className="text-sm text-muted-foreground">
                Every shipment on its way has arrived. Starts the customer&rsquo;s return window.
              </p>
            </ActionForm>
          </Section>
        ) : null}

        {canUpdate && allowed.ship ? <CancelRemainingCard orderId={order.id} data={fulfilment} /> : null}

        <Section title="Payment" flush>
          <div className="flex flex-col gap-4 px-4 py-4">
            <DescriptionList
              className="tabular-nums sm:grid-cols-[1fr_auto]"
              items={[
                {
                  term: "Subtotal",
                  description: <span className="block text-right">{money(order.subtotalMinor)}</span>,
                },
                ...(order.discountMinor > 0
                  ? [
                      {
                        term: `Discount${order.discountCode ? ` (${order.discountCode})` : ""}`,
                        description: <span className="block text-right">-{money(order.discountMinor)}</span>,
                      },
                    ]
                  : []),
                {
                  // A code that took nothing off the goods gave free delivery.
                  term:
                    order.discountCode && order.discountMinor === 0 && order.shippingMinor === 0
                      ? `Free delivery (${order.discountCode})`
                      : `Shipping${order.shippingMethod ? ` (${order.shippingMethod})` : ""}`,
                  description: <span className="block text-right">{money(order.shippingMinor)}</span>,
                },
                ...(order.giftWrap
                  ? [
                      {
                        term: "Gift wrap",
                        description: <span className="block text-right">{money(order.giftWrapMinor)}</span>,
                      },
                    ]
                  : []),
                {
                  term: `Tax ${order.taxInclusive ? "(included)" : "(added)"}`,
                  description: <span className="block text-right">{money(order.taxMinor)}</span>,
                },
                {
                  term: <span className="font-semibold text-foreground">Total</span>,
                  description: (
                    <span className="block text-right font-semibold">{money(order.totalMinor)}</span>
                  ),
                },
                {
                  term: `In euro at ${order.fxRate}`,
                  description: (
                    <span className="block text-right text-muted-foreground">
                      {displayMinor(order.eurTotalMinor, "EUR")}
                    </span>
                  ),
                },
              ]}
            />
          </div>
          <Separator />
          {order.taxScheme ? (
            // Why this order was taxed the way it was, in plain words (src/lib/tax/explain.ts).
            <p className="px-4 py-3 text-sm text-muted-foreground">
              <span className="font-medium text-foreground">Why this tax: </span>
              {explainScheme({
                scheme: order.taxScheme,
                home: shop.seller.country,
                country: order.taxCountry,
              })}
              {order.sellerVatNumber ? ` Tax number on the receipt: ${order.sellerVatNumber}.` : ""}
            </p>
          ) : null}
          <Table>
            <TableHeader className="bg-muted/60">
              <TableRow className="hover:bg-transparent">
                <TableHead className="px-4 text-xs text-muted-foreground">Whose tax</TableHead>
                <TableHead className="text-xs text-muted-foreground">On</TableHead>
                <TableHead className="text-xs text-muted-foreground">Rate</TableHead>
                <TableHead className="text-right text-xs text-muted-foreground">Taxable</TableHead>
                <TableHead className="px-4 text-right text-xs text-muted-foreground">Tax</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {taxLines.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="px-4">
                    {/^[A-Z]{2}$/.test(t.jurisdiction) ? countryName(t.jurisdiction) : t.jurisdiction}{" "}
                    {t.taxType === "sales_tax" ? "sales tax" : "VAT"}
                  </TableCell>
                  <TableCell>
                    {t.taxClass ? taxClassLabel(t.taxClass) : t.orderLineId ? "Goods" : "Delivery"}
                  </TableCell>
                  <TableCell>{displayBp(t.rateBp)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {displayMinor(t.taxableMinor, t.currency)}
                  </TableCell>
                  <TableCell className="px-4 text-right tabular-nums">
                    {displayMinor(t.amountMinor, t.currency)}
                  </TableCell>
                </TableRow>
              ))}
              {taxLines.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="px-4 text-muted-foreground">
                    No tax lines recorded.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          <Separator />
          <div className="flex flex-col gap-3 px-4 py-4">
            <h3 className="text-sm font-medium">Payments and refunds</h3>
            {payments.map((p) => (
              <div key={p.id} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="tabular-nums">{money(p.amountMinor)}</strong>
                  <StatusBadge status={p.status} />
                  <span className="text-muted-foreground">{p.provider}</span>
                  {p.stripePaymentIntentId ? (
                    <span className="font-mono text-xs">{p.stripePaymentIntentId}</span>
                  ) : null}
                  <span className="text-muted-foreground">refunded {money(p.refundedMinor)}</span>
                </div>
                {p.refunds.length > 0 ? (
                  <ul className="flex flex-col gap-1 text-xs">
                    {p.refunds.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-1.5">
                        {dateTime(r.createdAt)}: {displayMinor(r.amountMinor, r.currency)} ({r.reason}){" "}
                        {r.stripeRefundId ? (
                          <Badge tone="success">sent by Stripe</Badge>
                        ) : (
                          <Badge tone="neutral">recorded</Badge>
                        )}
                        {!r.stripeRefundId && p.provider === "stripe" && canRefund ? (
                          <ActionForm
                            action={retryRefundAction}
                            submit="Send again"
                            confirm="Send this refund again? If the first attempt went through, Stripe returns that refund instead of paying twice."
                          >
                            {hidden}
                            <input type="hidden" name="refundId" value={r.id} />
                          </ActionForm>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
            {payments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No payments recorded.</p>
            ) : null}
            {showRefund ? (
              <ActionForm
                action={refundOrderAction}
                submit="Refund"
                danger
                confirm="Send this refund? It cannot be undone."
              >
                {hidden}
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="refund-payment">Refund</FieldLabel>
                    <OptionSelect
                      id="refund-payment"
                      name="paymentId"
                      defaultValue={refundable[0]?.id ?? ""}
                      options={refundable.map((p) => ({
                        value: p.id,
                        label: `${money(p.amountMinor)} payment (${money(p.refundedMinor)} refunded)`,
                      }))}
                    />
                    <FieldDescription>
                      Card payments are refunded through Stripe at once. For an offline payment this only
                      records it: send the money back yourself.
                    </FieldDescription>
                  </Field>
                  <Field>
                    <Input
                      name="amountMinor"
                      inputMode="numeric"
                      required
                      placeholder="Amount in minor units"
                      aria-label="Refund amount in minor units"
                    />
                  </Field>
                  <Field>
                    <Input
                      name="reason"
                      required
                      maxLength={500}
                      placeholder="Reason"
                      aria-label="Refund reason"
                    />
                  </Field>
                </FieldGroup>
              </ActionForm>
            ) : null}
          </div>
        </Section>

        <OrderReturnsCard orderId={order.id} />

        <Section title="Timeline">
          <ol className="flex flex-col gap-3 text-sm">
            {statusLog.map((e) => (
              <li key={e.id} className="flex flex-col">
                <span>
                  {e.fromStatus ? `${label(e.fromStatus)} to ` : ""}
                  <strong>{label(e.toStatus)}</strong>
                </span>
                <span className="text-xs text-muted-foreground">
                  {dateTime(e.at)} by {e.actorType}
                  {e.reason ? `: ${e.reason}` : ""}
                </span>
              </li>
            ))}
            {statusLog.length === 0 ? <li className="text-muted-foreground">No history yet.</li> : null}
          </ol>
        </Section>

        <Section title="Internal notes" description="For staff only. Never shown to the customer.">
          <div className="flex flex-col gap-3 text-sm">
            {notes.length ? (
              <ol className="flex flex-col gap-3">
                {notes.map((n) => (
                  <li key={n.id} className="flex flex-col">
                    <span className="whitespace-pre-wrap">{n.body}</span>
                    <span className="text-xs text-muted-foreground">
                      {dateTime(n.createdAt)}
                      {n.adminName ? ` by ${n.adminName}` : ""}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-muted-foreground">No notes yet.</p>
            )}
            {canUpdate ? (
              <ActionForm action={addOrderNoteAction} submit="Add note">
                <input type="hidden" name="orderId" value={order.id} />
                <Field>
                  <FieldLabel htmlFor="order-note">Note</FieldLabel>
                  <Textarea id="order-note" name="body" required maxLength={ORDER_NOTE_MAX} rows={3} />
                </Field>
              </ActionForm>
            ) : null}
          </div>
        </Section>
      </PageColumns>
    </Page>
  );
}
