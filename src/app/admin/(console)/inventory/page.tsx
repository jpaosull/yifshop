import { ArrowRightLeftIcon, PackageIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listLocations } from "@/lib/inventory";
import { type InventoryTab, inventoryTable } from "@/lib/inventory/queries-admin";
import { Badge, IndexTable, Page, Pager, sp } from "../_components/ui";
import { OptionSelect } from "../catalogue/option-select";
import { StockDialog } from "./stock-dialog";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function InventoryPage({ searchParams }: PageProps<"/admin/inventory">) {
  const { admin } = await requireAdmin("inventory:read");
  const params = await searchParams;
  const canManage = can(admin.role, "inventory:manage");
  const q = sp(params.q)?.trim().slice(0, 100) || undefined;
  const tabParam = sp(params.tab);
  const tab: InventoryTab = tabParam === "low" || tabParam === "out" ? tabParam : "all";
  const page = Math.max(1, Number.parseInt(sp(params.page) ?? "1", 10) || 1);
  const db = getDb();
  const locations = await listLocations(db);
  const requested = sp(params.location);
  const location = locations.find((l) => l.id === requested);
  const { rows, hasMore, counts } = await inventoryTable(db, {
    q,
    locationId: location?.id,
    tab,
    page,
  });
  const defaultLocation = locations.find((l) => l.isDefault) ?? locations[0];

  const href = (t: InventoryTab) => {
    const p = new URLSearchParams();
    if (t !== "all") p.set("tab", t);
    if (q) p.set("q", q);
    if (location) p.set("location", location.id);
    const qs = p.toString();
    return qs ? `/admin/inventory?${qs}` : "/admin/inventory";
  };

  return (
    <Page
      title="Inventory"
      width="wide"
      subtitle={
        location
          ? `Stock at ${location.name}.`
          : "Stock across all locations. Available is what the website can sell: it leaves out units held back and locations that are switched off or don't sell online."
      }
      secondaryActions={
        <>
          {canManage ? (
            <Button variant="outline" nativeButton={false} render={<Link href="/admin/inventory/edit" />}>
              Bulk edit
            </Button>
          ) : null}
          <Button variant="outline" nativeButton={false} render={<Link href="/admin/inventory/transfers" />}>
            <ArrowRightLeftIcon data-icon="inline-start" />
            Transfers
          </Button>
        </>
      }
      primaryAction={
        canManage ? (
          <Button nativeButton={false} render={<Link href="/admin/inventory/transfers/new" />}>
            Create transfer
          </Button>
        ) : null
      }
    >
      <IndexTable
        tabs={[
          { label: "All", href: href("all"), active: tab === "all", count: counts.all },
          { label: "Low stock", href: href("low"), active: tab === "low", count: counts.low },
          { label: "Out of stock", href: href("out"), active: tab === "out", count: counts.out },
        ]}
        toolbar={
          <form className="flex w-full flex-wrap items-center gap-2">
            {tab !== "all" ? <input type="hidden" name="tab" value={tab} /> : null}
            <Input
              name="q"
              defaultValue={q}
              placeholder="Search product, variant or SKU"
              aria-label="Search inventory"
              className="w-72"
            />
            <OptionSelect
              name="location"
              label="Location"
              className="w-52"
              defaultValue={location?.id ?? ""}
              options={[
                { value: "", label: "All locations" },
                ...locations.map((l) => ({ value: l.id, label: l.name })),
              ]}
            />
            <Button type="submit" variant="outline">
              Filter
            </Button>
          </form>
        }
        headings={[
          "Product",
          "SKU",
          { label: "Reorder point", align: "end" },
          { label: "Committed", align: "end" },
          { label: "Held back", align: "end" },
          { label: "Available", align: "end" },
          { label: "On hand", align: "end" },
          ...(canManage ? [{ label: "", className: "w-24" }] : []),
        ]}
        empty={{
          icon: PackageIcon,
          title: q || tab !== "all" || location ? "No variants match" : "No counted stock yet",
          description:
            q || tab !== "all" || location
              ? "Try a different search, tab or location."
              : "A variant shows here once it has a stock figure. Set one on the product's variant.",
        }}
        footer={
          <Pager
            page={page}
            hasMore={hasMore}
            path="/admin/inventory"
            params={{ q, tab: tab === "all" ? undefined : tab, location: location?.id }}
          />
        }
      >
        {rows.map((r) => (
          <TableRow key={r.variantId}>
            <TableCell>
              <div className="flex items-center gap-3">
                {r.photo ? (
                  // biome-ignore lint/performance/noImgElement: small admin thumbnail of an arbitrary photo URL.
                  <img
                    src={r.photo}
                    alt=""
                    className="size-10 shrink-0 rounded-md border object-cover"
                    loading="lazy"
                  />
                ) : (
                  <div className="size-10 shrink-0 rounded-md border bg-muted" aria-hidden />
                )}
                <div className="min-w-0">
                  <Link href={`/admin/inventory/${r.variantId}`} className="font-semibold hover:underline">
                    {r.productTitle}
                  </Link>
                  <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    {r.variantTitle ? <span>{r.variantTitle}</span> : null}
                    {r.active ? null : <Badge tone="critical">inactive</Badge>}
                  </div>
                </div>
              </div>
            </TableCell>
            <TableCell className="text-muted-foreground">{r.sku}</TableCell>
            <TableCell className="text-right tabular-nums">{r.reorderPoint ?? ""}</TableCell>
            <TableCell className="text-right tabular-nums">{r.committed}</TableCell>
            <TableCell className="text-right tabular-nums">{r.heldBack || ""}</TableCell>
            <TableCell className="text-right tabular-nums">
              <span className="inline-flex items-center justify-end gap-2">
                {r.available <= 0 && r.backorder ? (
                  <Badge tone="info">Backorder</Badge>
                ) : r.available <= 0 ? (
                  <Badge tone="critical">Out of stock</Badge>
                ) : r.low ? (
                  <Badge tone="warning">Low</Badge>
                ) : null}
                {r.available}
              </span>
            </TableCell>
            <TableCell className="text-right tabular-nums">{r.onHand}</TableCell>
            {canManage && defaultLocation ? (
              <TableCell className="text-right">
                <StockDialog
                  variantId={r.variantId}
                  label={`${r.productTitle}${r.variantTitle ? `, ${r.variantTitle}` : ""} (${r.sku})`}
                  locations={locations.map((l) => ({ id: l.id, name: l.name }))}
                  locationId={location?.id ?? defaultLocation.id}
                  reorderPoint={r.reorderPoint}
                  reorderQuantity={r.reorderQuantity}
                />
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
