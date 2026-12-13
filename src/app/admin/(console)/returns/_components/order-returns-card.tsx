// The returns card for the admin order screen: the order's returns with links, and "Create return" when
// something sent can still be returned. Self-contained server component: give it the order id.
import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { can } from "@/lib/auth/admin/roles";
import { getCurrentAdminSession } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { listOrderReturns, returnableLines } from "@/lib/returns";
import { dateTime, Section } from "../../_components/ui";
import { ReturnBadge } from "./return-badge";

export async function OrderReturnsCard({ orderId }: { orderId: string }) {
  const s = await getCurrentAdminSession();
  if (s?.stage !== "active" || !can(s.admin.role, "returns:read")) return null;
  const db = getDb();
  const [rows, lines] = await Promise.all([listOrderReturns(db, orderId), returnableLines(db, orderId)]);
  const canCreate = can(s.admin.role, "returns:manage") && lines.some((l) => l.returnable > 0);
  if (rows.length === 0 && !canCreate) return null;
  return (
    <Section
      title="Returns"
      action={
        canCreate ? (
          <Button
            size="sm"
            variant="outline"
            nativeButton={false}
            render={<Link href={`/admin/returns/new?orderId=${orderId}`} />}
          >
            <PlusIcon data-icon="inline-start" />
            Create return
          </Button>
        ) : null
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No returns yet.</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col">
                <Link href={`/admin/returns/${r.id}`} className="font-medium hover:underline">
                  {r.number}
                </Link>
                <span className="text-xs text-muted-foreground">
                  {r.units} {r.units === 1 ? "item" : "items"} &middot; {dateTime(r.requestedAt)}
                  {r.refundAmountMinor !== null && r.status === "refunded"
                    ? ` · refunded ${displayMinor(r.refundAmountMinor, r.currency)}`
                    : ""}
                </span>
              </div>
              <ReturnBadge status={r.status} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
