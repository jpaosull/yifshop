import Link from "next/link";
import { notFound } from "next/navigation";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { transferDetail } from "@/lib/inventory/queries-admin";
import { ActionForm } from "../../../_components/action-form";
import {
  DescriptionList,
  dateTime,
  IndexTable,
  Page,
  PageColumns,
  Section,
  StatusBadge,
} from "../../../_components/ui";
import { cancelTransferFormAction, receiveTransferFormAction, sendTransferFormAction } from "../../actions";
import { TRANSFER_STATUS_LABELS } from "../labels";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function TransferPage({ params }: PageProps<"/admin/inventory/transfers/[transferId]">) {
  const { admin } = await requireAdmin("inventory:read");
  const { transferId } = await params;
  const d = await transferDetail(getDb(), transferId);
  if (!d) notFound();
  const { transfer: t, lines } = d;
  const canManage = can(admin.role, "inventory:manage");
  const receiving = t.status === "in_transit" && canManage;
  const hasReceipt = t.status === "received";

  return (
    <Page
      title={t.number}
      back={{ href: "/admin/inventory/transfers", label: "Transfers" }}
      badges={<StatusBadge status={t.status} label={TRANSFER_STATUS_LABELS[t.status]} />}
      subtitle={`${d.fromName} to ${d.toName}`}
      primaryAction={
        canManage && t.status === "draft" ? (
          <ActionForm
            action={sendTransferFormAction}
            submit="Send transfer"
            className="flex flex-col gap-0"
            confirm={`Take these units off the shelf at ${d.fromName}? They stay in transit until you receive them at ${d.toName}.`}
          >
            <input type="hidden" name="transferId" value={t.id} />
          </ActionForm>
        ) : null
      }
      secondaryActions={
        canManage && (t.status === "draft" || t.status === "in_transit") ? (
          <ActionForm
            action={cancelTransferFormAction}
            submit="Cancel transfer"
            danger
            className="flex flex-col gap-0"
            confirm={
              t.status === "in_transit"
                ? `Cancel ${t.number}? The units go back onto the shelf at ${d.fromName}.`
                : `Drop the draft ${t.number}? Nothing has moved.`
            }
          >
            <input type="hidden" name="transferId" value={t.id} />
          </ActionForm>
        ) : null
      }
    >
      <PageColumns
        aside={
          <Section title="Details">
            <DescriptionList
              items={[
                { term: "From", description: d.fromName },
                { term: "To", description: d.toName },
                { term: "Created", description: dateTime(t.createdAt) },
                { term: "Sent", description: dateTime(t.sentAt) || "Not yet" },
                { term: "Received", description: dateTime(t.receivedAt) || "Not yet" },
                ...(t.cancelledAt ? [{ term: "Cancelled", description: dateTime(t.cancelledAt) }] : []),
                ...(t.note ? [{ term: "Note", description: t.note }] : []),
              ]}
            />
          </Section>
        }
      >
        {receiving ? (
          <Section
            title="Receive"
            description="Enter what actually arrived. Anything short of what was sent is recorded as missing and put nowhere."
          >
            <ActionForm
              action={receiveTransferFormAction}
              submit="Receive transfer"
              className="flex flex-col gap-4"
            >
              <input type="hidden" name="transferId" value={t.id} />
              <ul className="flex flex-col gap-3">
                {lines.map((l) => (
                  <li key={l.id} className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_8rem]">
                    <label htmlFor={`rec-${l.id}`} className="min-w-0 text-sm">
                      <span className="font-medium">{l.productTitle}</span>
                      <span className="text-muted-foreground">
                        {l.variantTitle ? `, ${l.variantTitle}` : ""} ({l.sku}), sent {l.quantity}
                      </span>
                    </label>
                    <input type="hidden" name={`sent:${l.id}`} value={l.quantity} />
                    <Input
                      id={`rec-${l.id}`}
                      name={`received:${l.id}`}
                      inputMode="numeric"
                      pattern="[0-9]*"
                      defaultValue={l.quantity}
                      className="tabular-nums"
                    />
                  </li>
                ))}
              </ul>
            </ActionForm>
          </Section>
        ) : null}
        <Section title="Items" flush>
          <IndexTable
            headings={[
              "Product",
              "SKU",
              { label: "Units", align: "end" },
              ...(hasReceipt ? [{ label: "Received", align: "end" as const }] : []),
              ...(t.status === "draft" ? [{ label: `Free at ${d.fromName}`, align: "end" as const }] : []),
            ]}
          >
            {lines.map((l) => (
              <TableRow key={l.id}>
                <TableCell>
                  <Link href={`/admin/inventory/${l.variantId}`} className="font-medium hover:underline">
                    {l.productTitle}
                  </Link>
                  {l.variantTitle ? (
                    <div className="text-xs text-muted-foreground">{l.variantTitle}</div>
                  ) : null}
                </TableCell>
                <TableCell className="text-muted-foreground">{l.sku}</TableCell>
                <TableCell className="text-right tabular-nums">{l.quantity}</TableCell>
                {hasReceipt ? (
                  <TableCell className="text-right tabular-nums">
                    {l.quantityReceived}
                    {l.quantityReceived < l.quantity ? (
                      <span className="text-destructive"> ({l.quantity - l.quantityReceived} missing)</span>
                    ) : null}
                  </TableCell>
                ) : null}
                {t.status === "draft" ? (
                  <TableCell className="text-right tabular-nums">
                    <span className={l.freeAtOrigin < l.quantity ? "text-destructive" : undefined}>
                      {l.freeAtOrigin}
                    </span>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </IndexTable>
        </Section>
      </PageColumns>
    </Page>
  );
}
