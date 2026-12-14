import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TableCell, TableRow } from "@/components/ui/table";
import { locations } from "@/db";
import { requireAdmin } from "@/lib/auth/admin/session";
import { collectionReadiness, countryFromAddress } from "@/lib/collection/readiness";
import { getDb } from "@/lib/db";
import { listLocations, listMovements, locationLevels } from "@/lib/inventory";
import { movementReferences } from "@/lib/inventory/queries-admin";
import { ActionForm } from "../../_components/action-form";
import { Badge, dateTime, IndexTable, Page, PageColumns, Section } from "../../_components/ui";
import { reasonLabel, reasonTone } from "../../inventory/reasons";
import { saveCollectionFormAction, setDefaultLocationFormAction, updateLocationFormAction } from "../actions";
import { CollectionForm } from "../collection-form";
import { CollectionChecklist } from "../collection-status";
import { LocationForm } from "../location-form";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

export default async function LocationPage({ params }: PageProps<"/admin/locations/[locationId]">) {
  await requireAdmin("inventory:manage");
  const { locationId } = await params;
  const db = getDb();
  const location = (await listLocations(db)).find((l) => l.id === locationId);
  if (!location) notFound();
  const [levels, ledger] = await Promise.all([
    locationLevels(db, location.id, { limit: 200 }),
    listMovements(db, { locationId: location.id, limit: 20 }),
  ]);
  const refs = await movementReferences(db, ledger.rows);
  const [row] = await db.select().from(locations).where(eq(locations.id, location.id));
  if (!row) notFound();
  const readiness = await collectionReadiness(db, row);
  const canBeDefault = location.active && location.fulfilsOrders && location.sellsOnline;

  return (
    <Page
      title={location.name}
      back={{ href: "/admin/locations", label: "Locations" }}
      width="wide"
      badges={
        <>
          {location.isDefault ? <Badge tone="info">Default</Badge> : null}
          {location.collectionPoint ? (
            <Badge tone={readiness.live ? "info" : "warning"}>
              {readiness.live ? "Collection point" : "Collection not offered"}
            </Badge>
          ) : null}
          <Badge tone={location.active ? "success" : "neutral"}>
            {location.active ? "Active" : "Inactive"}
          </Badge>
        </>
      }
      secondaryActions={
        location.isDefault ? null : (
          <ActionForm
            action={setDefaultLocationFormAction}
            submit="Make default"
            className="flex flex-col gap-0"
            confirm={
              canBeDefault
                ? `Make ${location.name} the default location? The stock figure on a product variant is counted here, and orders fill from the default first when priorities tie.`
                : `${location.name} must be active and fulfil orders before it can be the default.`
            }
          >
            <input type="hidden" name="id" value={location.id} />
          </ActionForm>
        )
      }
    >
      <PageColumns
        aside={
          <>
            <div id="collection" className="scroll-mt-4">
              <Section title="Click and collect">
                <div className="flex flex-col gap-6">
                  <CollectionChecklist r={readiness} />
                  <CollectionForm
                    action={saveCollectionFormAction}
                    location={location}
                    countryGuess={location.country ? null : countryFromAddress(location.addressLines)}
                    markets={readiness.markets}
                  />
                </div>
              </Section>
            </div>
            <Section title="Details">
              <LocationForm action={updateLocationFormAction} submit="Save location" location={location} />
            </Section>
          </>
        }
      >
        <Section
          title="Stock here"
          description={`${location.onHand} on hand, ${location.committed} committed to orders${location.heldBack > 0 ? `, ${location.heldBack} held back from sale` : ""}.${location.sellsOnline ? "" : " Not sold online."}`}
          flush
        >
          <IndexTable
            headings={[
              "Product",
              "SKU",
              { label: "Committed", align: "end" },
              { label: "Held back", align: "end" },
              { label: "Available", align: "end" },
              { label: "On hand", align: "end" },
            ]}
            empty={{
              title: "Nothing counted here",
              description: "Count or transfer stock to this location.",
            }}
          >
            {levels.map((r) => (
              <TableRow key={r.variantId}>
                <TableCell>
                  <Link href={`/admin/inventory/${r.variantId}`} className="font-medium hover:underline">
                    {r.productTitle}
                  </Link>
                  {r.variantTitle ? (
                    <div className="text-xs text-muted-foreground">{r.variantTitle}</div>
                  ) : null}
                </TableCell>
                <TableCell className="text-muted-foreground">{r.sku}</TableCell>
                <TableCell className="text-right tabular-nums">{r.committed}</TableCell>
                <TableCell className="text-right tabular-nums">{r.heldBack}</TableCell>
                <TableCell className="text-right tabular-nums">{Math.max(r.available, 0)}</TableCell>
                <TableCell className="text-right tabular-nums">{r.onHand}</TableCell>
              </TableRow>
            ))}
          </IndexTable>
        </Section>
        <Section title="Recent movements" flush>
          <IndexTable
            headings={["Date", "Product", "Reason", { label: "On hand", align: "end" }, "Reference"]}
            empty={{ title: "No movements yet" }}
          >
            {ledger.rows.map((m) => {
              const ref =
                m.referenceType && m.referenceId
                  ? refs.get(`${m.referenceType}:${m.referenceId}`)
                  : undefined;
              return (
                <TableRow key={m.id}>
                  <TableCell className="whitespace-nowrap">{dateTime(m.createdAt)}</TableCell>
                  <TableCell>
                    <Link href={`/admin/inventory/${m.variantId}`} className="hover:underline">
                      {m.sku}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge tone={reasonTone(m.reason)}>{reasonLabel(m.reason)}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {m.onHandDelta === 0 ? "" : signed(m.onHandDelta)}
                  </TableCell>
                  <TableCell>
                    {ref?.href ? (
                      <Link href={ref.href} className="hover:underline">
                        {ref.label}
                      </Link>
                    ) : (
                      ref?.label
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </IndexTable>
        </Section>
      </PageColumns>
    </Page>
  );
}
