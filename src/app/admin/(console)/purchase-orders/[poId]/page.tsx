import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { listLocations } from "@/lib/inventory";
import {
  getPurchaseOrder,
  minorToDecimal,
  type PurchaseOrderDetail,
  supplierCatalogue,
} from "@/lib/purchasing";
import { ActionForm } from "../../_components/action-form";
import {
  Badge,
  DescriptionList,
  dateTime,
  IndexTable,
  Page,
  PageColumns,
  Section,
} from "../../_components/ui";
import { OptionSelect } from "../../catalogue/option-select";
import {
  addLineFormAction,
  cancelPurchaseOrderFormAction,
  closeShortFormAction,
  markOrderedFormAction,
  receiveDeliveryFormAction,
  removeLineFormAction,
  updateLineFormAction,
  updatePurchaseOrderFormAction,
} from "../actions";
import { day, isOverdue, PoStatusBadge } from "../status";

export const instant = false;

export default async function PurchaseOrderPage({ params }: PageProps<"/admin/purchase-orders/[poId]">) {
  const { admin } = await requireAdmin("purchasing:read");
  const { poId } = await params;
  if (!z.uuid().safeParse(poId).success) notFound();
  const db = getDb();
  const po = await getPurchaseOrder(db, poId);
  if (!po) notFound();
  const manage = can(admin.role, "purchasing:manage");
  const [locations, catalogue] = await Promise.all([
    listLocations(db),
    po.status === "draft" ? supplierCatalogue(db, po.supplierId) : Promise.resolve([]),
  ]);
  const idField = <input type="hidden" name="purchaseOrderId" value={po.id} />;
  const open = po.status === "ordered" || po.status === "partially_received";
  const money = (minor: number) => displayMinor(minor, po.currency);

  const secondary = (
    <>
      <Button
        variant="outline"
        nativeButton={false}
        render={<a href={`/admin/purchase-orders/${po.id}/print`} target="_blank" rel="noreferrer" />}
      >
        Print
      </Button>
      {manage && (po.status === "draft" || po.status === "ordered") ? (
        <ActionForm
          action={cancelPurchaseOrderFormAction}
          submit="Cancel order"
          danger
          confirm={`Cancel ${po.number}? Nothing has been received, so no stock changes.`}
          className="flex"
        >
          {idField}
        </ActionForm>
      ) : null}
      {manage && po.status === "partially_received" ? (
        <ActionForm
          action={closeShortFormAction}
          submit="Close short"
          confirm={`Mark ${po.number} as complete with ${po.lines.reduce((n, l) => n + l.outstanding, 0)} units not delivered? What arrived stays in stock.`}
          className="flex"
        >
          {idField}
        </ActionForm>
      ) : null}
    </>
  );

  return (
    <Page
      title={po.number}
      back={{ href: "/admin/purchase-orders", label: "Purchase orders" }}
      badges={
        <>
          <PoStatusBadge status={po.status} />
          {isOverdue(po) ? <Badge tone="critical">Overdue</Badge> : null}
        </>
      }
      subtitle={`${po.supplier.name} · ${po.currency}`}
      secondaryActions={secondary}
      primaryAction={
        manage && po.status === "draft" ? (
          <ActionForm action={markOrderedFormAction} submit="Mark as ordered" className="flex">
            {idField}
          </ActionForm>
        ) : undefined
      }
    >
      <PageColumns
        aside={
          <>
            <Section title="Supplier">
              <DescriptionList
                items={[
                  {
                    term: "Name",
                    description: (
                      <Link
                        href={`/admin/suppliers/${po.supplierId}`}
                        className="font-medium hover:underline"
                      >
                        {po.supplier.name}
                      </Link>
                    ),
                  },
                  ...(po.supplier.contactName
                    ? [{ term: "Contact", description: po.supplier.contactName }]
                    : []),
                  ...(po.supplier.email ? [{ term: "Email", description: po.supplier.email }] : []),
                  ...(po.supplier.phone ? [{ term: "Phone", description: po.supplier.phone }] : []),
                  { term: "Currency", description: po.currency },
                ]}
              />
            </Section>
            <Section title="Delivery">
              {manage && po.status !== "received" && po.status !== "cancelled" ? (
                <ActionForm action={updatePurchaseOrderFormAction} submit="Save details">
                  {idField}
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="po-location">Deliver to</FieldLabel>
                      <OptionSelect
                        id="po-location"
                        name="locationId"
                        defaultValue={po.locationId}
                        options={locations
                          .filter((l) => l.active || l.id === po.locationId)
                          .map((l) => ({ value: l.id, label: l.name }))}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="po-expected">Expected on</FieldLabel>
                      <Input
                        id="po-expected"
                        name="expectedAt"
                        type="date"
                        defaultValue={day(po.expectedAt)}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="po-ref">Supplier reference</FieldLabel>
                      <Input
                        id="po-ref"
                        name="supplierReference"
                        defaultValue={po.supplierReference ?? ""}
                        maxLength={100}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="po-notes">Notes</FieldLabel>
                      <Textarea
                        id="po-notes"
                        name="notes"
                        rows={4}
                        defaultValue={po.notes}
                        maxLength={4000}
                      />
                    </Field>
                  </FieldGroup>
                </ActionForm>
              ) : (
                <DescriptionList
                  items={[
                    { term: "Deliver to", description: po.locationName },
                    { term: "Expected", description: day(po.expectedAt) || "-" },
                    { term: "Reference", description: po.supplierReference || "-" },
                    {
                      term: "Notes",
                      description: po.notes ? <span className="whitespace-pre-line">{po.notes}</span> : "-",
                    },
                  ]}
                />
              )}
            </Section>
            <Section title="Dates">
              <DescriptionList
                items={[
                  { term: "Created", description: dateTime(po.createdAt) },
                  { term: "Ordered", description: dateTime(po.orderedAt) || "-" },
                  { term: "Completed", description: dateTime(po.receivedAt) || "-" },
                  ...(po.cancelledAt ? [{ term: "Cancelled", description: dateTime(po.cancelledAt) }] : []),
                ]}
              />
            </Section>
          </>
        }
      >
        {po.status === "draft" ? (
          <DraftLines po={po} manage={manage} catalogueSkus={catalogue.map((c) => c.sku)} />
        ) : (
          <IndexTable
            headings={[
              "Item",
              { label: "Ordered", align: "end" },
              { label: "Received", align: "end" },
              { label: "Outstanding", align: "end" },
              { label: "Unit cost", align: "end" },
              { label: "Total", align: "end" },
            ]}
            footer={
              <div className="ml-auto flex gap-6 text-sm">
                <span className="text-muted-foreground">Order total</span>
                <span className="font-semibold tabular-nums">{money(po.totalMinor)}</span>
              </div>
            }
          >
            {po.lines.map((l) => (
              <TableRow key={l.id}>
                <TableCell>
                  <div className="font-medium">{l.sku}</div>
                  <div className="text-xs text-muted-foreground">
                    {l.productTitle}
                    {l.variantTitle ? `, ${l.variantTitle}` : ""}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{l.quantityOrdered}</TableCell>
                <TableCell className="text-right tabular-nums">{l.quantityReceived}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {l.outstanding > 0 ? l.outstanding : po.status === "received" ? "0" : "-"}
                </TableCell>
                <TableCell className="text-right tabular-nums">{money(l.unitCostMinor)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(l.lineTotalMinor)}</TableCell>
              </TableRow>
            ))}
          </IndexTable>
        )}

        {manage && open ? <ReceiveForm po={po} locations={locations} /> : null}

        <Section title="Deliveries" description={po.receipts.length ? undefined : "Nothing received yet."}>
          {po.receipts.length ? (
            <ul className="flex flex-col divide-y">
              {po.receipts.map((r) => (
                <li key={r.id} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium">{dateTime(r.receivedAt)}</span>
                    <span className="text-xs text-muted-foreground">Put away at {r.locationName}</span>
                  </div>
                  <ul className="text-sm text-muted-foreground">
                    {r.lines.map((l) => (
                      <li key={`${r.id}-${l.sku}`} className="flex justify-between gap-3">
                        <span>
                          {l.quantity} x {l.sku}
                        </span>
                        <span className="tabular-nums">
                          at {displayMinor(l.unitCostMinor, l.costCurrency)} each
                        </span>
                      </li>
                    ))}
                  </ul>
                  {r.note ? <p className="text-sm">{r.note}</p> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </Section>
      </PageColumns>
    </Page>
  );
}

function DraftLines({
  po,
  manage,
  catalogueSkus,
}: {
  po: PurchaseOrderDetail;
  manage: boolean;
  catalogueSkus: string[];
}) {
  return (
    <>
      <Section
        title="Items"
        description={po.lines.length ? undefined : "No items yet. Add what you want to order."}
        footer={
          po.lines.length ? (
            <div className="flex gap-6 text-sm">
              <span className="text-muted-foreground">Order total</span>
              <span className="font-semibold tabular-nums">{displayMinor(po.totalMinor, po.currency)}</span>
            </div>
          ) : undefined
        }
      >
        {po.lines.length ? (
          <ul className="flex flex-col divide-y">
            {po.lines.map((l) => (
              <li
                key={l.id}
                className="flex flex-wrap items-end justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <div className="font-medium">{l.sku}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {l.productTitle}
                    {l.variantTitle ? `, ${l.variantTitle}` : ""}
                  </div>
                </div>
                {manage ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <ActionForm
                      action={updateLineFormAction}
                      submit="Save"
                      className="flex flex-wrap items-end gap-2"
                    >
                      <input type="hidden" name="purchaseOrderId" value={po.id} />
                      <input type="hidden" name="lineId" value={l.id} />
                      <Field className="w-24">
                        <FieldLabel htmlFor={`qty-${l.id}`}>Quantity</FieldLabel>
                        <Input
                          id={`qty-${l.id}`}
                          name="quantity"
                          type="number"
                          inputMode="numeric"
                          min={1}
                          defaultValue={l.quantityOrdered}
                          className="text-right tabular-nums"
                        />
                      </Field>
                      <Field className="w-32">
                        <FieldLabel htmlFor={`cost-${l.id}`}>Unit cost ({po.currency})</FieldLabel>
                        <Input
                          id={`cost-${l.id}`}
                          name="unitCost"
                          inputMode="decimal"
                          defaultValue={minorToDecimal(l.unitCostMinor)}
                          className="text-right tabular-nums"
                        />
                      </Field>
                    </ActionForm>
                    <ActionForm
                      action={removeLineFormAction}
                      submit="Remove"
                      danger
                      confirm={`Remove ${l.sku} from ${po.number}?`}
                      className="flex"
                    >
                      <input type="hidden" name="purchaseOrderId" value={po.id} />
                      <input type="hidden" name="lineId" value={l.id} />
                    </ActionForm>
                  </div>
                ) : (
                  <div className="text-sm tabular-nums">
                    {l.quantityOrdered} x {displayMinor(l.unitCostMinor, po.currency)}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </Section>
      {manage ? (
        <Section title="Add an item">
          <ActionForm action={addLineFormAction} submit="Add item" className="flex flex-col gap-3">
            <input type="hidden" name="purchaseOrderId" value={po.id} />
            <FieldGroup className="grid gap-4 sm:grid-cols-3">
              <Field>
                <FieldLabel htmlFor="add-sku">SKU</FieldLabel>
                <Input
                  id="add-sku"
                  name="sku"
                  required
                  maxLength={100}
                  list="supplier-skus"
                  autoComplete="off"
                />
                <datalist id="supplier-skus">
                  {catalogueSkus.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
                <FieldDescription>Suggestions come from the supplier's catalogue.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="add-qty">Quantity</FieldLabel>
                <Input
                  id="add-qty"
                  name="quantity"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  required
                  defaultValue={1}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="add-cost">Unit cost ({po.currency})</FieldLabel>
                <Input id="add-cost" name="unitCost" inputMode="decimal" placeholder="Usual cost" />
                <FieldDescription>Empty uses the supplier's usual cost.</FieldDescription>
              </Field>
            </FieldGroup>
          </ActionForm>
        </Section>
      ) : null}
    </>
  );
}

function ReceiveForm({
  po,
  locations,
}: {
  po: PurchaseOrderDetail;
  locations: Awaited<ReturnType<typeof listLocations>>;
}) {
  const lines = po.lines.filter((l) => l.outstanding > 0);
  return (
    <Section
      title="Receive a delivery"
      description="Enter what arrived. Stock goes up now and the average cost is updated."
    >
      <ActionForm action={receiveDeliveryFormAction} submit="Receive delivery">
        <input type="hidden" name="purchaseOrderId" value={po.id} />
        <ul className="flex flex-col divide-y">
          {lines.map((l) => (
            <li key={l.id} className="flex flex-wrap items-end justify-between gap-3 py-3 first:pt-0">
              <input type="hidden" name="lineId" value={l.id} />
              <div className="min-w-0">
                <div className="font-medium">{l.sku}</div>
                <div className="text-xs text-muted-foreground">{l.outstanding} outstanding</div>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <Field className="w-28">
                  <FieldLabel htmlFor={`recv-${l.id}`}>Received</FieldLabel>
                  <Input
                    id={`recv-${l.id}`}
                    name="quantity"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={l.outstanding}
                    placeholder="0"
                    className="text-right tabular-nums"
                  />
                </Field>
                <Field className="w-40">
                  <FieldLabel htmlFor={`rcost-${l.id}`}>
                    Unit cost ({l.needsOwnCurrencyCost ? l.variantCostCurrency : po.currency})
                  </FieldLabel>
                  <Input
                    id={`rcost-${l.id}`}
                    name="unitCost"
                    inputMode="decimal"
                    placeholder={l.needsOwnCurrencyCost ? "Required" : minorToDecimal(l.unitCostMinor)}
                    className="text-right tabular-nums"
                  />
                  {l.needsOwnCurrencyCost ? (
                    <FieldDescription>
                      Costed in {l.variantCostCurrency}: enter this delivery's cost in that currency.
                    </FieldDescription>
                  ) : null}
                </Field>
              </div>
            </li>
          ))}
        </ul>
        <FieldGroup className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="recv-location">Put away at</FieldLabel>
            <OptionSelect
              id="recv-location"
              name="locationId"
              defaultValue={po.locationId}
              options={locations
                .filter((l) => l.active || l.id === po.locationId)
                .map((l) => ({ value: l.id, label: l.name }))}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="recv-note">Note</FieldLabel>
            <Input
              id="recv-note"
              name="note"
              maxLength={500}
              placeholder="Delivery note number, damage, ..."
            />
          </Field>
        </FieldGroup>
      </ActionForm>
    </Section>
  );
}
