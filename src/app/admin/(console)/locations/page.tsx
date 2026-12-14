import { MapPinIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listLocations } from "@/lib/inventory";
import { Badge, IndexTable, Page } from "../_components/ui";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function LocationsPage() {
  await requireAdmin("inventory:manage");
  const rows = await listLocations(getDb());
  return (
    <Page
      title="Locations"
      width="wide"
      subtitle={
        <>
          Where stock is kept. A location is never deleted, because the stock history points at it: switch it
          off instead. To let customers collect from a location, see{" "}
          <Link href="/admin/collection" className="underline underline-offset-4">
            Click and collect
          </Link>
          .
        </>
      }
      primaryAction={
        <Button nativeButton={false} render={<Link href="/admin/locations/new" />}>
          Add location
        </Button>
      }
    >
      <IndexTable
        headings={[
          "Location",
          "Status",
          { label: "Priority", align: "end" },
          { label: "Committed", align: "end" },
          { label: "On hand", align: "end" },
        ]}
        empty={{ icon: MapPinIcon, title: "No locations" }}
      >
        {rows.map((l) => (
          <TableRow key={l.id}>
            <TableCell>
              <Link href={`/admin/locations/${l.id}`} className="font-semibold hover:underline">
                {l.name}
              </Link>
              <div className="text-xs text-muted-foreground">{l.addressLines.join(", ")}</div>
            </TableCell>
            <TableCell>
              <div className="flex flex-wrap gap-1">
                {l.isDefault ? <Badge tone="info">Default</Badge> : null}
                <Badge tone={l.active ? "success" : "neutral"}>{l.active ? "Active" : "Inactive"}</Badge>
                {l.fulfilsOrders ? null : <Badge tone="neutral">Not for orders</Badge>}
                {l.fulfilsOrders && !l.sellsOnline ? <Badge tone="neutral">Not sold online</Badge> : null}
                {l.collectionPoint ? <Badge tone="info">Collection point</Badge> : null}
                {l.heldBack > 0 ? <Badge tone="neutral">{l.heldBack} held back</Badge> : null}
              </div>
            </TableCell>
            <TableCell className="text-right tabular-nums">{l.priority}</TableCell>
            <TableCell className="text-right tabular-nums">{l.committed}</TableCell>
            <TableCell className="text-right tabular-nums">{l.onHand}</TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
