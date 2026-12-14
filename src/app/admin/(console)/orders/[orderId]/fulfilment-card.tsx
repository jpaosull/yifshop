// The order screen's fulfilment cards: what is left to send per location (with a "Create shipment" form
// for each), the shipments made so far with their actions, and cancelling units that won't be sent.
import { PrinterIcon, TagIcon } from "lucide-react";
import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FulfilmentStatus } from "@/db";
import type { orderFulfilment } from "@/lib/fulfilment/queries";
import type { orderLabelPanel } from "@/lib/shipping-labels/core";
import { ActionForm } from "../../_components/action-form";
import { Badge, type BadgeTone, dateTime, Section } from "../../_components/ui";
import {
  cancelShipmentAction,
  cancelUnsentAction,
  createShipmentAction,
  deliverShipmentAction,
  markShippedAction,
  shipShipmentAction,
} from "../actions";
import { CarrierLabelPanel } from "./carrier-label";

type Data = Awaited<ReturnType<typeof orderFulfilment>>;
type LabelPanel = Awaited<ReturnType<typeof orderLabelPanel>>;

const SHIPMENT_TONE: Record<FulfilmentStatus, BadgeTone> = {
  pending: "warning",
  shipped: "info",
  delivered: "success",
  cancelled: "neutral",
};
const SHIPMENT_LABEL: Record<FulfilmentStatus, string> = {
  pending: "Pending",
  shipped: "Sent",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

function TrackingFields({
  idPrefix,
  defaults,
}: {
  idPrefix: string;
  defaults?: { carrier: string | null; trackingNumber: string | null; trackingUrl: string | null };
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-carrier`}>Carrier</FieldLabel>
        <Input
          id={`${idPrefix}-carrier`}
          name="carrier"
          maxLength={60}
          placeholder="e.g. An Post"
          defaultValue={defaults?.carrier ?? ""}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-tracking`}>Tracking number</FieldLabel>
        <Input
          id={`${idPrefix}-tracking`}
          name="trackingNumber"
          maxLength={80}
          defaultValue={defaults?.trackingNumber ?? ""}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-url`}>Tracking link</FieldLabel>
        <Input
          id={`${idPrefix}-url`}
          name="trackingUrl"
          type="url"
          maxLength={500}
          placeholder="https://..."
          defaultValue={defaults?.trackingUrl ?? ""}
        />
      </Field>
    </div>
  );
}

/** Units still to send, per location, each with a form to make a shipment from there. */
export function ToSendCard({
  orderId,
  data,
  canUpdate,
  canShip,
  notYet = null,
}: {
  orderId: string;
  data: Data;
  canUpdate: boolean;
  /** The order's state lets units be sent (being prepared or partly sent). */
  canShip: boolean;
  /** Why nothing can be sent yet (the customer's change window, checks), shown in place of the forms. */
  notYet?: string | null;
}) {
  const unsent = data.lines.reduce((s, l) => s + l.unsent, 0);
  if (unsent === 0) return null;
  const editable = canUpdate && canShip;
  return (
    <Section
      title="To send"
      description={`${unsent} ${unsent === 1 ? "item" : "items"} not in a shipment yet`}
      action={
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link href={`/admin/fulfilment/pick-list?order=${orderId}`} />}
        >
          <PrinterIcon data-icon="inline-start" />
          Pick list
        </Button>
      }
    >
      <div className="flex flex-col gap-6">
        {!editable && notYet ? (
          <Alert>
            <AlertTitle>Can&rsquo;t be sent yet</AlertTitle>
            <AlertDescription>{notYet}</AlertDescription>
          </Alert>
        ) : null}
        {data.byLocation.map((g) => {
          const table = (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="text-xs text-muted-foreground">Item</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">Here</TableHead>
                  {editable ? (
                    <TableHead className="w-24 text-right text-xs text-muted-foreground">Send</TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {g.items.map(({ line, quantity }) => (
                  <TableRow key={line.id}>
                    <TableCell>
                      <div className="font-medium">{line.title}</div>
                      <div className="text-xs text-muted-foreground">{line.sku}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{quantity}</TableCell>
                    {editable ? (
                      <TableCell className="text-right">
                        <input type="hidden" name="lineId" value={line.id} />
                        <Input
                          name="quantity"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={quantity}
                          defaultValue={quantity}
                          aria-label={`Quantity of ${line.sku} to send`}
                          className="ml-auto w-20 text-right tabular-nums"
                        />
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          );
          return (
            <div key={g.location.id} className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold">{g.location.name}</h3>
                {g.location.isDefault ? <Badge tone="neutral">Default</Badge> : null}
                {!g.location.active ? <Badge tone="critical">Switched off</Badge> : null}
              </div>
              {editable ? (
                <ActionForm action={createShipmentAction} submit="Create shipment">
                  <input type="hidden" name="orderId" value={orderId} />
                  <input type="hidden" name="locationId" value={g.location.id} />
                  {table}
                  <FieldGroup>
                    <TrackingFields idPrefix={`new-${g.location.id}`} />
                    <FieldSet>
                      <FieldLegend variant="label">When</FieldLegend>
                      <RadioGroup name="mode" defaultValue="ship" className="flex flex-wrap gap-4">
                        <Field orientation="horizontal" className="w-auto">
                          <RadioGroupItem id={`mode-ship-${g.location.id}`} value="ship" />
                          <FieldLabel htmlFor={`mode-ship-${g.location.id}`} className="font-normal">
                            Ship now and email the customer
                          </FieldLabel>
                        </Field>
                        <Field orientation="horizontal" className="w-auto">
                          <RadioGroupItem id={`mode-pending-${g.location.id}`} value="pending" />
                          <FieldLabel htmlFor={`mode-pending-${g.location.id}`} className="font-normal">
                            Save as pending (to pick and pack)
                          </FieldLabel>
                        </Field>
                      </RadioGroup>
                    </FieldSet>
                  </FieldGroup>
                </ActionForm>
              ) : (
                table
              )}
            </div>
          );
        })}

        {data.waiting.length > 0 ? (
          <Alert>
            <AlertTitle>Not ready to send</AlertTitle>
            <AlertDescription>
              <ul className="flex flex-col gap-0.5">
                {data.waiting.map((w) => (
                  <li key={`${w.line.id}-${w.kind}`}>
                    {w.quantity} &times; {w.line.title} ({w.line.sku}):{" "}
                    {w.kind === "preorder"
                      ? "a pre-order that isn't ready yet"
                      : "not in stock at any location yet"}
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}

        {editable ? (
          <>
            <Separator />
            <ActionForm
              action={markShippedAction}
              submit="Mark as shipped"
              confirm="Send everything that is left (and any pending shipments) and email the customer?"
            >
              <input type="hidden" name="orderId" value={orderId} />
              <FieldGroup>
                <Field>
                  <FieldLabel>Ship everything left</FieldLabel>
                  <FieldDescription>
                    One shipment per location the items are at, plus any pending shipments. Emails the
                    customer once per parcel. Carrier and tracking are optional.
                  </FieldDescription>
                </Field>
                <TrackingFields idPrefix="all" />
              </FieldGroup>
            </ActionForm>
          </>
        ) : null}
      </div>
    </Section>
  );
}

/** Every shipment of the order with its items, tracking and actions. */
export function ShipmentsCard({
  orderId,
  data,
  canUpdate,
  labels,
}: {
  orderId: string;
  data: Data;
  canUpdate: boolean;
  /** Carrier labels: bought ones, and quotes when a label provider is set up. */
  labels: LabelPanel;
}) {
  if (data.shipments.length === 0) return null;
  const anyPending = data.shipments.some((s) => s.status === "pending");
  const ref = (fulfilmentId: string) => (
    <>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="fulfilmentId" value={fulfilmentId} />
    </>
  );
  return (
    <Section title="Shipments" flush>
      <div className="flex flex-col divide-y">
        {data.shipments.map((s, i) => (
          <div key={s.id} className="flex flex-col gap-3 px-4 py-4 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">Shipment {i + 1}</span>
                  <Badge tone={SHIPMENT_TONE[s.status]}>{SHIPMENT_LABEL[s.status]}</Badge>
                </div>
                <span className="text-xs text-muted-foreground">
                  From {s.locationName} &middot; made {dateTime(s.createdAt)}
                  {s.shippedAt ? <> &middot; sent {dateTime(s.shippedAt)}</> : null}
                  {s.deliveredAt ? <> &middot; delivered {dateTime(s.deliveredAt)}</> : null}
                  {s.cancelledAt ? <> &middot; cancelled {dateTime(s.cancelledAt)}</> : null}
                </span>
              </div>
              {s.status !== "cancelled" ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    nativeButton={false}
                    render={<Link href={`/admin/fulfilment/${s.id}/packing-slip`} />}
                  >
                    <PrinterIcon data-icon="inline-start" />
                    Packing slip
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    nativeButton={false}
                    render={<a href={`/admin/fulfilment/${s.id}/label`} target="_blank" rel="noreferrer" />}
                  >
                    <TagIcon data-icon="inline-start" />
                    Print label
                  </Button>
                </div>
              ) : null}
            </div>
            <ul className="flex flex-col gap-0.5">
              {s.items.map((it) => (
                <li key={it.orderLineId} className="flex justify-between gap-3">
                  <span>
                    {it.title} <span className="text-xs text-muted-foreground">{it.sku}</span>
                  </span>
                  <span className="tabular-nums">&times; {it.quantity}</span>
                </li>
              ))}
            </ul>
            {s.carrier || s.trackingNumber ? (
              <p>
                {s.carrier ? `${s.carrier} ` : ""}
                {s.trackingNumber ? (
                  s.trackingUrl ? (
                    <a
                      className="font-medium underline underline-offset-2"
                      href={s.trackingUrl}
                      rel="noreferrer"
                      target="_blank"
                    >
                      {s.trackingNumber}
                    </a>
                  ) : (
                    s.trackingNumber
                  )
                ) : null}
              </p>
            ) : null}
            <CarrierLabelPanel
              orderId={orderId}
              shipment={s}
              label={labels.labels.get(s.id)}
              quote={labels.quotes.get(s.id)}
              enabled={labels.enabled}
              canUpdate={canUpdate}
            />
            {canUpdate && s.status === "pending" ? (
              <div className="flex flex-col gap-3 rounded-lg bg-muted p-3">
                <ActionForm action={shipShipmentAction} submit="Mark shipped">
                  {ref(s.id)}
                  <TrackingFields idPrefix={`ship-${s.id}`} defaults={s} />
                </ActionForm>
                <ActionForm
                  action={cancelShipmentAction}
                  submit="Cancel shipment"
                  danger
                  confirm="Cancel this pending shipment? Its items go back to the order's items to send."
                >
                  {ref(s.id)}
                </ActionForm>
              </div>
            ) : null}
            {canUpdate && s.status === "shipped" ? (
              <ActionForm action={deliverShipmentAction} submit="Mark delivered">
                {ref(s.id)}
              </ActionForm>
            ) : null}
          </div>
        ))}
        {!labels.enabled && canUpdate && anyPending ? (
          <p className="px-4 py-3 text-xs text-muted-foreground">
            Carrier labels can be bought here once a label provider is set up (SHIPPING_LABEL_PROVIDER).
          </p>
        ) : null}
      </div>
    </Section>
  );
}

/** Cancel units that won't be sent (never back in stock, the customer changed their mind). */
export function CancelRemainingCard({ orderId, data }: { orderId: string; data: Data }) {
  const lines = data.lines.filter((l) => l.unsent > 0);
  if (lines.length === 0) return null;
  return (
    <Section
      title="Cancel remaining items"
      description="Items that won't be sent. Their stock is released; refund them separately."
    >
      <div className="flex flex-col gap-5">
        {lines.map((l) => (
          <ActionForm
            key={l.id}
            action={cancelUnsentAction}
            submit="Cancel items"
            danger
            confirm={`Cancel these units of ${l.sku}? They won't be sent and can't be added back.`}
          >
            <input type="hidden" name="orderId" value={orderId} />
            <input type="hidden" name="orderLineId" value={l.id} />
            <FieldGroup>
              <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
                <Field>
                  <FieldLabel htmlFor={`cancel-q-${l.id}`}>
                    {l.sku} ({l.unsent} unsent)
                  </FieldLabel>
                  <Input
                    id={`cancel-q-${l.id}`}
                    name="quantity"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={l.unsent}
                    defaultValue={l.unsent}
                    required
                    className="tabular-nums"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`cancel-r-${l.id}`}>Reason</FieldLabel>
                  <Input id={`cancel-r-${l.id}`} name="reason" required maxLength={500} />
                </Field>
              </div>
            </FieldGroup>
          </ActionForm>
        ))}
      </div>
    </Section>
  );
}
