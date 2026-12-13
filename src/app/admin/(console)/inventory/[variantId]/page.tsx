import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge as UiBadge } from "@/components/ui/badge";
import { TableCell, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { listLocations, listMovements, variantLevels } from "@/lib/inventory";
import { movementReferences, variantHeader } from "@/lib/inventory/queries-admin";
import { sellLimits } from "@/lib/selling/data";
import {
  Badge,
  DescriptionList,
  dateTime,
  IndexTable,
  Page,
  PageColumns,
  Section,
  sp,
} from "../../_components/ui";
import { reasonLabel, reasonTone } from "../reasons";
import { StockDialog } from "../stock-dialog";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

export default async function VariantInventoryPage({
  params,
  searchParams,
}: PageProps<"/admin/inventory/[variantId]">) {
  const { admin } = await requireAdmin("inventory:read");
  const { variantId } = await params;
  const query = await searchParams;
  const db = getDb();
  const v = await variantHeader(db, variantId);
  if (!v) notFound();
  const canManage = can(admin.role, "inventory:manage");

  // Pages by movement id: `before` is the oldest id on the page before; `trail` remembers the way back.
  const before = Number.parseInt(sp(query.before) ?? "", 10) || undefined;
  const [levels, locations, ledger, runs] = await Promise.all([
    variantLevels(db, v.variantId),
    listLocations(db),
    listMovements(db, { variantId: v.variantId, before, limit: 50 }),
    sellLimits(db, [v.variantId]),
  ]);
  const run = runs.get(v.variantId) ?? null;
  const refs = await movementReferences(db, ledger.rows);
  const defaultLocation = locations.find((l) => l.isDefault) ?? locations[0];
  const last = ledger.rows.at(-1);
  const label = `${v.productTitle}${v.variantTitle ? `, ${v.variantTitle}` : ""} (${v.sku})`;

  return (
    <Page
      title={v.productTitle}
      subtitle={[v.variantTitle, v.sku].filter(Boolean).join(" - ")}
      back={{ href: "/admin/inventory", label: "Inventory" }}
      badges={
        v.tracked ? (
          v.available <= 0 ? (
            <Badge tone="critical">Out of stock</Badge>
          ) : v.reorderPoint !== null && v.available <= v.reorderPoint ? (
            <Badge tone="warning">Low stock</Badge>
          ) : null
        ) : (
          <Badge tone="neutral">Not tracked</Badge>
        )
      }
      primaryAction={
        canManage && v.tracked && defaultLocation ? (
          <StockDialog
            variantId={v.variantId}
            label={label}
            locations={locations.map((l) => ({ id: l.id, name: l.name }))}
            locationId={defaultLocation.id}
            reorderPoint={v.reorderPoint}
            reorderQuantity={v.reorderQuantity}
            heldBack={Object.fromEntries(levels.map((l) => [l.locationId, l.heldBack]))}
            triggerLabel="Change stock"
          />
        ) : null
      }
      width="wide"
    >
      <PageColumns
        aside={
          <Section title="Variant">
            <DescriptionList
              items={[
                {
                  term: "Product",
                  description: (
                    <Link className="hover:underline" href={`/admin/catalogue/${v.productId}`}>
                      {v.productTitle}
                    </Link>
                  ),
                },
                {
                  term: "Available",
                  description: v.tracked ? (
                    <span className="tabular-nums">{v.available}</span>
                  ) : (
                    "Not tracked"
                  ),
                },
                {
                  term: "Limited run",
                  description: run
                    ? `${run.name ? `${run.name}: ` : ""}${run.sold} of ${run.limit} sold`
                    : "None",
                },
                { term: "When out of stock", description: v.backorder ? "Keeps selling" : "Sold out" },
                { term: "Reorder point", description: v.reorderPoint ?? "Not set" },
                { term: "Reorder quantity", description: v.reorderQuantity ?? "Not set" },
                {
                  term: "Unit cost",
                  description:
                    v.costMinor !== null && v.costCurrency
                      ? displayMinor(v.costMinor, v.costCurrency)
                      : "Not set",
                },
                { term: "Status", description: v.active ? "Active" : "Inactive" },
              ]}
            />
          </Section>
        }
      >
        <Section title="Stock by location" flush>
          <IndexTable
            headings={[
              "Location",
              { label: "Committed", align: "end" },
              { label: "Held back", align: "end" },
              { label: "Available", align: "end" },
              { label: "On hand", align: "end" },
            ]}
            empty={{
              title: "No stock at any location",
              description: "Count or adjust stock to put some on a shelf.",
            }}
          >
            {levels.map((l) => (
              <TableRow key={l.locationId}>
                <TableCell>
                  <Link href={`/admin/locations/${l.locationId}`} className="font-medium hover:underline">
                    {l.locationName}
                  </Link>
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {l.isDefault ? <UiBadge variant="info">Default</UiBadge> : null}
                    {l.active ? null : <UiBadge variant="neutral">Inactive</UiBadge>}
                    {l.fulfilsOrders ? null : <UiBadge variant="neutral">Not for orders</UiBadge>}
                    {l.fulfilsOrders && !l.sellsOnline ? (
                      <UiBadge variant="neutral">Not sold online</UiBadge>
                    ) : null}
                    {l.committed > l.onHand ? (
                      <UiBadge variant="warning">Short by {l.committed - l.onHand}</UiBadge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{l.committed}</TableCell>
                <TableCell className="text-right tabular-nums">{l.heldBack}</TableCell>
                <TableCell className="text-right tabular-nums">{Math.max(l.available, 0)}</TableCell>
                <TableCell className="text-right tabular-nums">{l.onHand}</TableCell>
              </TableRow>
            ))}
          </IndexTable>
        </Section>

        <Section
          title="Stock movements"
          description="Every change to this variant's stock, newest first."
          flush
        >
          <IndexTable
            headings={[
              "Date",
              "Location",
              "Reason",
              { label: "On hand", align: "end" },
              { label: "Committed", align: "end" },
              { label: "After", align: "end" },
              "Reference",
              "By",
              "Note",
            ]}
            empty={{ title: "No movements yet" }}
            footer={
              <nav className="flex items-center gap-2 text-sm" aria-label="Pages">
                {before ? (
                  <Link className="font-medium hover:underline" href={`/admin/inventory/${v.variantId}`}>
                    Newest
                  </Link>
                ) : null}
                {ledger.hasMore && last ? (
                  <Link
                    className="font-medium hover:underline"
                    href={`/admin/inventory/${v.variantId}?before=${last.id}`}
                  >
                    Older
                  </Link>
                ) : null}
              </nav>
            }
          >
            {ledger.rows.map((m) => {
              const ref =
                m.referenceType && m.referenceId
                  ? refs.get(`${m.referenceType}:${m.referenceId}`)
                  : undefined;
              return (
                <TableRow key={m.id}>
                  <TableCell className="whitespace-nowrap">{dateTime(m.createdAt)}</TableCell>
                  <TableCell>{m.locationName}</TableCell>
                  <TableCell>
                    <Badge tone={reasonTone(m.reason)}>{reasonLabel(m.reason)}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {m.onHandDelta === 0 ? "" : signed(m.onHandDelta)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {m.committedDelta === 0 ? "" : signed(m.committedDelta)}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">
                    {m.onHandAfter} on hand, {m.committedAfter} committed
                  </TableCell>
                  <TableCell>
                    {ref ? (
                      ref.href ? (
                        <Link href={ref.href} className="hover:underline">
                          {ref.label}
                        </Link>
                      ) : (
                        ref.label
                      )
                    ) : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {m.actorType === "admin" ? "Staff" : m.actorType}
                  </TableCell>
                  <TableCell className="max-w-64 text-muted-foreground">{m.note}</TableCell>
                </TableRow>
              );
            })}
          </IndexTable>
        </Section>
      </PageColumns>
    </Page>
  );
}
