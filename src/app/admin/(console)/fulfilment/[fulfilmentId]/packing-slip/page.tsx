import { notFound } from "next/navigation";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireAdmin } from "@/lib/auth/admin/session";
import { describeAnswers } from "@/lib/cart/personalisation";
import { getDb } from "@/lib/db";
import { marketForOrder } from "@/lib/email/order-confirmation";
import { AGE_CHECK_NOTICE } from "@/lib/fulfilment/label";
import { packingSlip } from "@/lib/fulfilment/queries";
import { dueLabel } from "@/lib/scheduling/time";
import { shop } from "@/shop.config";
import { Badge, dateTime, IndexTable, Page, Section } from "../../../_components/ui";
import { PrintButton } from "../../_components/print-button";
import { PrintSheet } from "../../_components/print-sheet";

export const instant = false;

export default async function PackingSlipPage({
  params,
}: PageProps<"/admin/fulfilment/[fulfilmentId]/packing-slip">) {
  await requireAdmin("orders:read");
  const { fulfilmentId } = await params;
  const slip = await packingSlip(getDb(), fulfilmentId);
  if (!slip) notFound();
  const { shipment, order, items, fromAddress } = slip;
  const market = marketForOrder(order.market);
  const to = order.shippingAddress;
  const toLines = to
    ? [to.name, to.line1, to.line2, to.city, to.region, to.postalCode, to.country].filter(Boolean)
    : [];
  const from = fromAddress.length > 0 ? fromAddress : shop.seller.address;
  // Click and collect: handed over at the counter to the customer named here.
  const collection = order.collectionLocationId !== null;
  const due = dueLabel(
    { date: order.dueDate, slotStart: order.dueSlotStart, slotEnd: order.dueSlotEnd },
    market.locale,
  );

  return (
    <Page
      title={`Packing slip: ${order.number}`}
      back={{ href: `/admin/orders/${order.id}`, label: `Order ${order.number}` }}
      badges={shipment.status === "cancelled" ? <Badge tone="neutral">Cancelled shipment</Badge> : null}
      primaryAction={<PrintButton />}
    >
      <PrintSheet>
        <Section>
          <div className="flex flex-col gap-6 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex flex-col gap-0.5">
                <span className="text-lg font-bold">{shop.name}</span>
                {from.map((l) => (
                  <span key={l} className="text-muted-foreground">
                    {l}
                  </span>
                ))}
              </div>
              <div className="flex flex-col gap-0.5 text-right">
                <span className="font-semibold">Order {order.number}</span>
                <span className="text-muted-foreground">Placed {dateTime(order.placedAt)}</span>
                <span className="text-muted-foreground">
                  {collection ? "Collect from" : "Sent from"} {shipment.locationName}
                </span>
                {order.shippingMethod && !collection ? (
                  <span className="text-muted-foreground">{order.shippingMethod}</span>
                ) : null}
                {due ? (
                  <span className="font-semibold">
                    {collection ? "Collection" : "Delivery"} day: {due}
                  </span>
                ) : null}
              </div>
            </div>
            {slip.ageCheck ? (
              <p className="rounded-md border-2 border-dashed border-foreground p-2 text-center font-bold">
                {AGE_CHECK_NOTICE}
                {slip.ageCheck.minimumAge ? ` (${slip.ageCheck.minimumAge}+)` : ""}
              </p>
            ) : null}
            {order.gift ? (
              // A gift: the message for the recipient, and a gift receipt says so (a packing slip never shows
              // prices). The message is the customer's own text, shown as plain text.
              <div className="flex flex-col gap-1 rounded-md border border-border p-3">
                <span className="font-semibold">
                  {order.giftReceipt ? "Gift receipt" : "A gift for you"}
                  {order.giftWrap ? " · Gift wrap this order" : ""}
                </span>
                {order.giftMessage ? (
                  <p className="text-base break-words whitespace-pre-line">{order.giftMessage}</p>
                ) : null}
              </div>
            ) : null}
            {collection ? (
              <div className="flex flex-col gap-0.5">
                <span className="text-2xl font-bold uppercase">Collection</span>
                <span className="text-lg font-semibold">{order.collectionName ?? "No name given"}</span>
                {order.collectionPhone ? <span>{order.collectionPhone}</span> : null}
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                <span className="text-xs font-medium text-muted-foreground uppercase">Ship to</span>
                {toLines.length > 0 ? (
                  toLines.map((l) => <span key={l}>{l}</span>)
                ) : (
                  <span className="text-muted-foreground">No address on the order</span>
                )}
              </div>
            )}
          </div>
        </Section>
        <IndexTable headings={["", "Item", "SKU", { label: "Qty", align: "end" }]}>
          {items.map((it) => {
            const answers = describeAnswers(it.fields, it.personalisation, market);
            return (
              <TableRow key={it.orderLineId}>
                <TableCell className="w-8 align-top">
                  <span aria-hidden className="inline-block size-4 rounded-sm border border-input" />
                </TableCell>
                <TableCell className="whitespace-normal">
                  <div className="font-medium">{it.title}</div>
                  {answers.map((a) => (
                    <div key={a.label} className="text-xs whitespace-pre-wrap text-muted-foreground">
                      {a.label}: {a.value}
                    </div>
                  ))}
                </TableCell>
                <TableCell className="font-mono text-xs align-top">{it.sku}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums align-top">
                  {it.quantity}
                  {it.quantity < it.ordered ? (
                    <div className="text-xs font-normal text-muted-foreground">of {it.ordered}</div>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </IndexTable>
        {shipment.carrier || shipment.trackingNumber ? (
          <p className="text-sm">
            Tracking: {[shipment.carrier, shipment.trackingNumber].filter(Boolean).join(" ")}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Questions about your order? Write to {shop.supportEmail}.
        </p>
      </PrintSheet>
    </Page>
  );
}
