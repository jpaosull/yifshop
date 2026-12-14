import { SearchIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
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
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { ORDER_STATUS_LABELS, type OrderStatus } from "@/lib/orders/status";
import { findOrdersForReturn, staffReturnableOrder } from "@/lib/returns/admin";
import { notReturnable, returnReason } from "@/lib/returns/rules";
import { RETURN_REASON_LABELS, RETURN_REASONS } from "@/lib/returns/status";
import { ActionForm } from "../../_components/action-form";
import { IndexTable, Page, Section, StatusBadge, sp } from "../../_components/ui";
import { OptionSelect } from "../_components/option-select";
import { createReturnAction } from "../actions";

export const instant = false;

const query = z.object({
  orderId: z.uuid().optional().catch(undefined),
  q: z.string().trim().max(100).optional().catch(undefined),
});

/** /admin/returns/new?orderId=...: staff open a return for an order (or search for one first). */
export default async function NewReturnPage({ searchParams }: PageProps<"/admin/returns/new">) {
  await requireAdmin("returns:manage");
  const raw = await searchParams;
  const f = query.parse({ orderId: sp(raw.orderId), q: sp(raw.q) });
  const db = getDb();
  const back = { href: "/admin/returns", label: "Returns" };

  if (!f.orderId) {
    const found = f.q ? await findOrdersForReturn(db, f.q) : [];
    return (
      <Page title="Create return" back={back} subtitle="Find the order the items came from.">
        <IndexTable
          toolbar={
            <form className="flex w-full flex-wrap items-center gap-2">
              <Input
                name="q"
                defaultValue={f.q}
                placeholder="Order number or email"
                aria-label="Find an order"
                className="w-72"
              />
              <Button type="submit" variant="outline">
                <SearchIcon data-icon="inline-start" />
                Find
              </Button>
            </form>
          }
          headings={["Order", "Email", "Status"]}
          empty={{
            title: f.q ? "No sent orders match" : "Search for an order",
            description: "Only orders with something sent can have a return.",
            icon: SearchIcon,
          }}
        >
          {found.map((o) => (
            <TableRow key={o.id}>
              <TableCell>
                <Link href={`/admin/returns/new?orderId=${o.id}`} className="font-semibold hover:underline">
                  {o.number}
                </Link>
              </TableCell>
              <TableCell>{o.email}</TableCell>
              <TableCell>
                <StatusBadge status={o.status} label={ORDER_STATUS_LABELS[o.status as OrderStatus]} />
              </TableCell>
            </TableRow>
          ))}
        </IndexTable>
      </Page>
    );
  }

  const data = await staffReturnableOrder(db, f.orderId);
  if (!data) notFound();
  const { order, lines } = data;
  const any = lines.some((l) => l.returnable > 0);
  const exempt = lines.some((l) => l.returnable > 0 && notReturnable(l.returnRule));
  return (
    <Page
      title="Create return"
      back={{ href: `/admin/orders/${order.id}`, label: `Order ${order.number}` }}
      subtitle={
        <>
          For order{" "}
          <Link href={`/admin/orders/${order.id}`} className="font-medium text-foreground hover:underline">
            {order.number}
          </Link>{" "}
          ({order.email}). Staff can return any sent item at any time.
        </>
      }
    >
      <Section>
        {any ? (
          <ActionForm action={createReturnAction} submit="Create return">
            <input type="hidden" name="orderId" value={order.id} />
            <FieldGroup>
              <FieldSet>
                <FieldLegend variant="label">Items</FieldLegend>
                <FieldGroup className="gap-3">
                  {lines.map((l) => (
                    <Field key={l.id} orientation="horizontal" className="items-center justify-between">
                      <FieldLabel htmlFor={`q-${l.id}`} className="flex-col items-start gap-0.5 font-normal">
                        <span className="font-medium">{l.title}</span>
                        <span className="text-xs text-muted-foreground">
                          {l.sku} &middot; {l.fulfilled} sent, {l.returned} returned
                          {l.onOpenReturns ? `, ${l.onOpenReturns} on open returns` : ""}
                        </span>
                        {notReturnable(l.returnRule) ? (
                          <span className="text-xs font-medium text-destructive">
                            Marked can&apos;t be returned: {returnReason(l.returnRule, l.returnNote)}
                          </span>
                        ) : null}
                      </FieldLabel>
                      <Input
                        id={`q-${l.id}`}
                        name={`q:${l.id}`}
                        type="number"
                        min={0}
                        max={l.returnable}
                        defaultValue={0}
                        disabled={l.returnable === 0}
                        className="w-24 tabular-nums"
                      />
                    </Field>
                  ))}
                </FieldGroup>
              </FieldSet>
              <Field>
                <FieldLabel htmlFor="new-reason">Reason</FieldLabel>
                <OptionSelect
                  id="new-reason"
                  name="reason"
                  defaultValue="defective"
                  options={RETURN_REASONS.map((r) => ({ value: r, label: RETURN_REASON_LABELS[r] }))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="new-customer-note">What the customer said</FieldLabel>
                <Textarea id="new-customer-note" name="customerNote" rows={2} maxLength={1000} />
              </Field>
              <Field>
                <FieldLabel htmlFor="new-staff-note">Internal note</FieldLabel>
                <Textarea id="new-staff-note" name="staffNote" rows={2} maxLength={2000} />
                {exempt ? (
                  <FieldDescription>
                    Needed to take back an item marked can&apos;t be returned: say why (it arrived damaged, a
                    goodwill gesture). It is kept with the return and in the audit log.
                  </FieldDescription>
                ) : null}
              </Field>
              <Field orientation="horizontal">
                <Checkbox id="new-approve" name="approve" value="on" defaultChecked />
                <FieldLabel htmlFor="new-approve" className="font-normal">
                  Approve now and email the customer where to send it
                </FieldLabel>
              </Field>
              <FieldDescription>
                Units already returned or on an open return can't be chosen again.
              </FieldDescription>
            </FieldGroup>
          </ActionForm>
        ) : (
          <p className="text-sm text-muted-foreground">
            Nothing on this order can be returned: nothing was sent yet, or everything sent is already
            returned or on an open return.
          </p>
        )}
      </Section>
    </Page>
  );
}
