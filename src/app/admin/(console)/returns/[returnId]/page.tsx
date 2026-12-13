import Link from "next/link";
import { notFound } from "next/navigation";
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
import { Textarea } from "@/components/ui/textarea";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { ORDER_STATUS_LABELS, type OrderStatus } from "@/lib/orders/status";
import { getReturnAdmin } from "@/lib/returns/admin";
import {
  RETURN_CONDITION_LABELS,
  RETURN_CONDITIONS,
  RETURN_DISPOSITION_LABELS,
  RETURN_REASON_LABELS,
  RETURN_STATUS_LABELS,
  returnActionsFor,
} from "@/lib/returns/status";
import { ActionForm } from "../../_components/action-form";
import { DescriptionList, dateTime, Page, PageColumns, Section, StatusBadge } from "../../_components/ui";
import { OptionSelect } from "../_components/option-select";
import { ReturnBadge } from "../_components/return-badge";
import {
  approveReturnAction,
  cancelReturnAction,
  closeReturnAction,
  receiveReturnAction,
  refundReturnAction,
  rejectReturnAction,
  retryReturnRefundAction,
  saveReturnNoteAction,
} from "../actions";

export const instant = false;

export default async function ReturnPage({ params }: PageProps<"/admin/returns/[returnId]">) {
  const { admin } = await requireAdmin("returns:read");
  const { returnId } = await params;
  const r = await getReturnAdmin(getDb(), returnId);
  if (!r) notFound();
  const canManage = can(admin.role, "returns:manage");
  const canRefund = can(admin.role, "orders:refund");
  const allowed = returnActionsFor(r.status);
  const money = (n: number) => displayMinor(n, r.currency);
  const hidden = <input type="hidden" name="returnId" value={r.id} />;
  const defaultLocation = r.locations.find((l) => l.isDefault)?.id ?? r.locations[0]?.id ?? "";
  const locationOptions = r.locations.map((l) => ({
    value: l.id,
    label: l.isDefault ? `${l.name} (default)` : l.name,
  }));
  const sendingRefund = r.status === "received" && r.refundId !== null;

  return (
    <Page
      title={`Return ${r.number}`}
      back={{ href: "/admin/returns", label: "Returns" }}
      badges={<ReturnBadge status={r.status} />}
      subtitle={
        <>
          Order{" "}
          <Link href={`/admin/orders/${r.order.id}`} className="font-medium text-foreground hover:underline">
            {r.order.number}
          </Link>{" "}
          &middot; asked {dateTime(r.requestedAt)} &middot;{" "}
          {r.initiatedBy === "staff"
            ? `opened by ${r.createdByName ?? "staff"}`
            : "requested by the customer"}
        </>
      }
    >
      <PageColumns
        aside={
          <>
            <Section title="Order">
              <DescriptionList
                items={[
                  {
                    term: "Order",
                    description: (
                      <Link href={`/admin/orders/${r.order.id}`} className="font-medium hover:underline">
                        {r.order.number}
                      </Link>
                    ),
                  },
                  { term: "Email", description: r.order.email },
                  {
                    term: "Status",
                    description: (
                      <StatusBadge
                        status={r.order.status}
                        label={ORDER_STATUS_LABELS[r.order.status as OrderStatus] ?? r.order.status}
                      />
                    ),
                  },
                  {
                    term: "Delivered",
                    description: r.order.deliveredAt ? dateTime(r.order.deliveredAt) : "Not yet",
                  },
                  { term: "Reason", description: RETURN_REASON_LABELS[r.reason] },
                ]}
              />
            </Section>

            {r.customerNote ? (
              <Section title="Customer's note">
                <p className="text-sm whitespace-pre-wrap">{r.customerNote}</p>
              </Section>
            ) : null}

            <Section title="Refund">
              <div className="flex flex-col gap-4 text-sm">
                {r.refund ? (
                  <DescriptionList
                    items={[
                      {
                        term: "Amount",
                        description: <span className="tabular-nums">{money(r.refund.amountMinor)}</span>,
                      },
                      { term: "Recorded", description: dateTime(r.refund.createdAt) },
                      {
                        term: "Payment",
                        description:
                          r.refund.provider === "stripe"
                            ? (r.refund.stripeRefundId ?? "Waiting for Stripe")
                            : "Offline: returned by hand",
                      },
                    ]}
                  />
                ) : (
                  <DescriptionList
                    className="tabular-nums sm:grid-cols-[1fr_auto]"
                    items={[
                      ...r.quote.perLine.map((l) => ({
                        term: `${l.units} × ${l.title}`,
                        description: <span className="block text-right">{money(l.amountMinor)}</span>,
                      })),
                      {
                        term: "Items",
                        description: (
                          <span className="block text-right font-medium">{money(r.quote.linesMinor)}</span>
                        ),
                      },
                      {
                        term: "Delivery paid",
                        description: <span className="block text-right">{money(r.quote.shippingMinor)}</span>,
                      },
                    ]}
                  />
                )}
                {sendingRefund ? (
                  <p className="text-muted-foreground">
                    A refund is being sent. This return moves to refunded once it goes.
                  </p>
                ) : null}
                {sendingRefund && canManage && canRefund ? (
                  <ActionForm
                    action={retryReturnRefundAction}
                    submit="Send the refund again"
                    confirm="Send this refund again? If the first attempt went through, Stripe returns that refund instead of paying twice."
                  >
                    {hidden}
                    <FieldDescription>
                      If the last attempt timed out, sending again is safe: it uses the same refund.
                    </FieldDescription>
                  </ActionForm>
                ) : null}
                {allowed.refund && !sendingRefund && canManage && canRefund ? (
                  <ActionForm
                    action={refundReturnAction}
                    submit="Refund"
                    confirm="Send this refund to the customer? It can't be undone."
                  >
                    {hidden}
                    <FieldGroup>
                      <Field>
                        <FieldLabel htmlFor="refund-amount">Amount (minor units)</FieldLabel>
                        <Input
                          id="refund-amount"
                          name="amountMinor"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          placeholder={String(r.quote.linesMinor)}
                        />
                        <FieldDescription>
                          Leave empty for the returned items&apos; value ({money(r.quote.linesMinor)}), plus
                          delivery if ticked below.
                        </FieldDescription>
                      </Field>
                      <Field orientation="horizontal">
                        <Checkbox id="refund-shipping" name="includeShipping" value="on" />
                        <FieldLabel htmlFor="refund-shipping" className="font-normal">
                          Refund delivery too ({money(r.quote.shippingMinor)})
                        </FieldLabel>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="refund-note">Note</FieldLabel>
                        <Input id="refund-note" name="note" maxLength={500} placeholder="Optional" />
                      </Field>
                    </FieldGroup>
                  </ActionForm>
                ) : null}
                {allowed.refund && canManage && !canRefund ? (
                  <p className="text-xs text-muted-foreground">Refunds need an owner or staff role.</p>
                ) : null}
              </div>
            </Section>

            {canManage && (allowed.approve || allowed.reject || allowed.close || allowed.cancel) ? (
              <Section title="Actions">
                <div className="flex flex-col gap-5">
                  {allowed.approve ? (
                    <ActionForm action={approveReturnAction} submit="Approve">
                      {hidden}
                      <FieldGroup>
                        <Field>
                          <FieldLabel htmlFor="approve-location">Send it back to</FieldLabel>
                          <OptionSelect
                            id="approve-location"
                            name="locationId"
                            defaultValue={defaultLocation}
                            options={locationOptions}
                          />
                          <FieldDescription>Its address goes in the email to the customer.</FieldDescription>
                        </Field>
                        <Field>
                          <FieldLabel htmlFor="approve-note">Instructions</FieldLabel>
                          <Textarea
                            id="approve-note"
                            name="note"
                            rows={2}
                            maxLength={1000}
                            placeholder="Optional, e.g. use the prepaid label we sent"
                          />
                        </Field>
                      </FieldGroup>
                    </ActionForm>
                  ) : null}
                  {allowed.reject ? (
                    <ActionForm
                      action={rejectReturnAction}
                      submit="Decline"
                      danger
                      confirm="Decline this return? The customer is emailed the reason."
                    >
                      {hidden}
                      <Field>
                        <FieldLabel htmlFor="reject-note">Why (sent to the customer)</FieldLabel>
                        <Textarea id="reject-note" name="note" rows={2} required maxLength={1000} />
                      </Field>
                    </ActionForm>
                  ) : null}
                  {allowed.close && !sendingRefund ? (
                    <ActionForm action={closeReturnAction} submit="Close return">
                      {hidden}
                      <Field>
                        <FieldLabel htmlFor="close-note">Close</FieldLabel>
                        <Input id="close-note" name="note" maxLength={1000} placeholder="Optional note" />
                        <FieldDescription>
                          {r.status === "received"
                            ? "Finish without a refund (exchange, credit)."
                            : "Nothing more to do."}
                        </FieldDescription>
                      </Field>
                    </ActionForm>
                  ) : null}
                  {allowed.cancel ? (
                    <ActionForm
                      action={cancelReturnAction}
                      submit="Cancel return"
                      danger
                      confirm="Cancel this return? Its items can be returned again later."
                    >
                      {hidden}
                      <Field>
                        <FieldLabel htmlFor="cancel-note">Cancel</FieldLabel>
                        <Input id="cancel-note" name="note" maxLength={1000} placeholder="Optional reason" />
                      </Field>
                    </ActionForm>
                  ) : null}
                </div>
              </Section>
            ) : null}

            <Section title="Internal note" description="Never shown to the customer.">
              {canManage ? (
                <ActionForm action={saveReturnNoteAction} submit="Save note">
                  {hidden}
                  <Textarea
                    name="staffNote"
                    rows={3}
                    maxLength={2000}
                    defaultValue={r.staffNote}
                    aria-label="Internal note"
                  />
                </ActionForm>
              ) : (
                <p className="text-sm whitespace-pre-wrap">{r.staffNote || "None."}</p>
              )}
            </Section>
          </>
        }
      >
        <Section title="Items" flush>
          <Table>
            <TableHeader className="bg-muted/60">
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 px-4 text-xs text-muted-foreground">Item</TableHead>
                <TableHead className="h-9 px-3 text-xs text-muted-foreground">Reason</TableHead>
                <TableHead className="h-9 px-3 text-right text-xs text-muted-foreground">Asked</TableHead>
                <TableHead className="h-9 px-3 text-right text-xs text-muted-foreground">Received</TableHead>
                <TableHead className="h-9 px-3 text-xs text-muted-foreground">Condition</TableHead>
                <TableHead className="h-9 px-4 text-xs text-muted-foreground">Goes to</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="px-4 py-2.5">
                    <div className="font-medium">{l.title}</div>
                    <div className="text-xs text-muted-foreground">
                      {l.sku} &middot; {l.orderedQuantity} ordered
                    </div>
                  </TableCell>
                  <TableCell className="px-3">{RETURN_REASON_LABELS[l.reason]}</TableCell>
                  <TableCell className="px-3 text-right tabular-nums">{l.quantity}</TableCell>
                  <TableCell className="px-3 text-right tabular-nums">
                    {r.receivedAt ? l.quantityReceived : "–"}
                  </TableCell>
                  <TableCell className="px-3">
                    {l.condition ? RETURN_CONDITION_LABELS[l.condition] : "–"}
                  </TableCell>
                  <TableCell className="px-4">
                    {l.disposition === "restock" ? (
                      `${RETURN_DISPOSITION_LABELS.restock}: ${l.restockLocationName ?? ""}`
                    ) : l.disposition ? (
                      RETURN_DISPOSITION_LABELS[l.disposition]
                    ) : l.restockLocationName ? (
                      <span className="text-muted-foreground">Expected at {l.restockLocationName}</span>
                    ) : (
                      "–"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>

        {allowed.receive && canManage ? (
          <Section
            title="Receive"
            description="When the parcel arrives: what came back, its condition, and whether it goes back into stock or is written off."
          >
            <ActionForm action={receiveReturnAction} submit="Mark as received">
              {hidden}
              <div className="flex flex-col gap-6">
                {r.lines.map((l) => (
                  <FieldSet key={l.id}>
                    <FieldLegend variant="label">
                      {l.title} <span className="text-muted-foreground">({l.quantity} expected)</span>
                    </FieldLegend>
                    <FieldGroup className="grid gap-3 sm:grid-cols-[6rem_1fr_1fr_1fr]">
                      <Field>
                        <FieldLabel htmlFor={`q-${l.id}`}>Received</FieldLabel>
                        <Input
                          id={`q-${l.id}`}
                          name={`q:${l.id}`}
                          type="number"
                          min={0}
                          max={l.quantity}
                          defaultValue={l.quantity}
                          className="tabular-nums"
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`condition-${l.id}`}>Condition</FieldLabel>
                        <OptionSelect
                          id={`condition-${l.id}`}
                          name={`condition:${l.id}`}
                          defaultValue="as_new"
                          options={RETURN_CONDITIONS.map((c) => ({
                            value: c,
                            label: RETURN_CONDITION_LABELS[c],
                          }))}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`disposition-${l.id}`}>What happens</FieldLabel>
                        <OptionSelect
                          id={`disposition-${l.id}`}
                          name={`disposition:${l.id}`}
                          defaultValue="restock"
                          options={[
                            { value: "restock", label: RETURN_DISPOSITION_LABELS.restock },
                            { value: "write_off", label: RETURN_DISPOSITION_LABELS.write_off },
                          ]}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`location-${l.id}`}>Restock at</FieldLabel>
                        <OptionSelect
                          id={`location-${l.id}`}
                          name={`location:${l.id}`}
                          defaultValue={l.restockLocationId ?? defaultLocation}
                          options={locationOptions}
                        />
                      </Field>
                    </FieldGroup>
                  </FieldSet>
                ))}
                <Field>
                  <FieldLabel htmlFor="receive-note">Note</FieldLabel>
                  <Input id="receive-note" name="note" maxLength={1000} placeholder="Optional" />
                  <FieldDescription>
                    Restocked units are added to that location&apos;s stock (ledger: return restock).
                    Written-off units don&apos;t touch stock.
                  </FieldDescription>
                </Field>
              </div>
            </ActionForm>
          </Section>
        ) : null}

        <Section title="Timeline">
          <ol className="flex flex-col gap-3 text-sm">
            {r.log.map((e) => (
              <li key={e.id} className="flex flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <ReturnBadge status={e.toStatus} />
                  <span className="text-muted-foreground">
                    {dateTime(e.at)} &middot;{" "}
                    {e.actorType === "admin"
                      ? "staff"
                      : e.actorType === "customer"
                        ? "customer"
                        : e.actorType}
                    {e.fromStatus ? ` (from ${RETURN_STATUS_LABELS[e.fromStatus].toLowerCase()})` : ""}
                  </span>
                </div>
                {e.reason ? <p className="whitespace-pre-wrap">{e.reason}</p> : null}
              </li>
            ))}
          </ol>
        </Section>
      </PageColumns>
    </Page>
  );
}
