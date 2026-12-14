// Settings > Click and collect (docs/delivery-dates.md): every location, whether customers can collect
// there now, and what stops it, with a link to set it up on the location's page. Collection is set up per
// stock location because the stock for a collected order comes from that location.
import { MapPinIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireAdmin } from "@/lib/auth/admin/session";
import { allCollectionReadiness } from "@/lib/collection/readiness";
import { getDb } from "@/lib/db";
import { IndexTable, Page, Section } from "../_components/ui";
import { CollectionBadge } from "../locations/collection-status";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function CollectionPage() {
  await requireAdmin("inventory:manage");
  const rows = await allCollectionReadiness(getDb());
  const live = rows.filter((r) => r.live);
  return (
    <Page
      title="Click and collect"
      width="wide"
      subtitle={
        live.length > 0
          ? `Customers can collect from ${live.map((r) => r.location.name).join(", ")}.`
          : "Off: no location takes collection orders yet."
      }
    >
      <Section title="How it works">
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
          <li>
            Pick the location customers collect from below and choose <strong>Set up</strong>. Give its
            country, a fee for each market (0 for free) and its opening hours, tick{" "}
            <strong>Customers can collect here</strong> and save.
          </li>
          <li>
            Checkout then offers <strong>Delivery</strong> or <strong>Collect</strong>. It offers collection
            only when every item in the cart is in stock at that location, so keep stock there.
          </li>
          <li>
            Optional: let customers pick a collection day and time under{" "}
            <Link href="/admin/delivery-dates" className="underline underline-offset-4">
              Delivery dates
            </Link>
            .
          </li>
          <li>
            On the order, press <strong>Ready for collection</strong> (the customer is emailed where and when
            to collect), then <strong>Collected</strong>. See what&apos;s due each day in{" "}
            <Link href="/admin/due" className="underline underline-offset-4">
              Orders due
            </Link>
            .
          </li>
        </ol>
      </Section>
      <Section title="Locations" flush>
        <IndexTable
          headings={["Location", "Click and collect", "Offered in", "What's missing", ""]}
          empty={{ icon: MapPinIcon, title: "No locations" }}
        >
          {rows.map((r) => {
            const missing = [
              ...r.checks.filter((c) => !c.ok).map((c) => c.label),
              ...(r.switchedOn && !r.markets.some((m) => m.offered) ? ["No market with a fee"] : []),
              ...(r.missingStock > 0 ? [`${r.missingStock} product options with no stock here`] : []),
            ];
            const offered = r.markets.filter((m) => m.offered);
            return (
              <TableRow key={r.location.id}>
                <TableCell>
                  <div className="font-semibold">{r.location.name}</div>
                  <div className="text-xs text-muted-foreground">{r.location.addressLines.join(", ")}</div>
                </TableCell>
                <TableCell>
                  <CollectionBadge r={r} />
                </TableCell>
                <TableCell className="text-sm whitespace-normal">
                  {offered.length > 0 ? (
                    offered.map((m) => `${m.name} (${m.detail})`).join(", ")
                  ) : (
                    <span className="text-muted-foreground">Nowhere</span>
                  )}
                </TableCell>
                <TableCell className="min-w-48 text-sm whitespace-normal text-muted-foreground">
                  {missing.length > 0 ? missing.join(" · ") : r.switchedOn ? "Nothing" : ""}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    size="sm"
                    variant={r.switchedOn ? "outline" : "default"}
                    nativeButton={false}
                    render={<Link href={`/admin/locations/${r.location.id}#collection`} />}
                  >
                    {r.switchedOn ? "Edit" : "Set up"}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </IndexTable>
      </Section>
    </Page>
  );
}
