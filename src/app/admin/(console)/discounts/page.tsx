import Link from "next/link";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { listDiscounts } from "@/lib/admin-data/discounts";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayBp, displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { Badge, IndexTable, Page, sp } from "../_components/ui";
import { DiscountForm } from "./discount-form";

export const instant = false;

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

type View = "active" | "scheduled" | "expired" | "disabled";
const VIEWS: { key: View; label: string }[] = [
  { key: "active", label: "Active" },
  { key: "scheduled", label: "Scheduled" },
  { key: "expired", label: "Expired" },
  { key: "disabled", label: "Disabled" },
];

export default async function DiscountsPage({ searchParams }: PageProps<"/admin/discounts">) {
  await requireAdmin("discounts:write");
  const params = await searchParams;
  const all = await listDiscounts(getDb());
  const now = new Date();
  const viewOf = (d: (typeof all)[number]): View => {
    if (!d.active) return "disabled";
    if (d.endsAt && d.endsAt < now) return "expired";
    if (d.startsAt && d.startsAt > now) return "scheduled";
    return "active";
  };
  const selected = VIEWS.find((v) => v.key === sp(params.status))?.key;
  const rows = selected ? all.filter((d) => viewOf(d) === selected) : all;
  return (
    <Page
      title="Discounts"
      width="wide"
      subtitle="Promo codes. Percent discounts are stored in basis points, fixed amounts in minor units of one currency."
      primaryAction={
        <Button nativeButton={false} render={<Link href="#new" />}>
          Create discount
        </Button>
      }
    >
      <IndexTable
        tabs={[
          { label: "All", href: "/admin/discounts", active: !selected, count: all.length },
          ...VIEWS.map((v) => ({
            label: v.label,
            href: `/admin/discounts?status=${v.key}`,
            active: selected === v.key,
            count: all.filter((d) => viewOf(d) === v.key).length,
          })),
        ]}
        headings={["Code", "Discount", "Markets", "Valid", { label: "Used", align: "end" }, "Status"]}
        empty={{ title: "No discount codes", description: "Create a code below." }}
      >
        {rows.map((d) => {
          const view = viewOf(d);
          return (
            <TableRow key={d.id}>
              <TableCell>
                <Link href={`/admin/discounts/${d.id}`} className="font-semibold hover:underline">
                  {d.code}
                </Link>
                {d.description ? <div className="text-xs text-muted-foreground">{d.description}</div> : null}
              </TableCell>
              <TableCell>
                {d.kind === "percent" && d.percentBp !== null
                  ? `${displayBp(d.percentBp)} off`
                  : d.kind === "fixed" && d.amountMinor !== null && d.currency
                    ? `${displayMinor(d.amountMinor, d.currency)} off`
                    : "Free shipping"}
              </TableCell>
              <TableCell>{d.markets?.join(", ") ?? "All"}</TableCell>
              <TableCell>
                {day(d.startsAt) || "any time"} to {day(d.endsAt) || "no end"}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {d.redemptionCount}
                {d.maxRedemptions ? ` of ${d.maxRedemptions}` : ""}
              </TableCell>
              <TableCell>
                <Badge tone={view === "active" ? "success" : view === "scheduled" ? "info" : "neutral"}>
                  {VIEWS.find((v) => v.key === view)?.label}
                </Badge>
              </TableCell>
            </TableRow>
          );
        })}
      </IndexTable>
      <div id="new" className="flex scroll-mt-20 flex-col gap-3">
        <h2 className="text-base font-semibold">New discount</h2>
        <DiscountForm d={null} />
      </div>
    </Page>
  );
}
