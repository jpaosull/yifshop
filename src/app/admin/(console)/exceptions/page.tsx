import Link from "next/link";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { exceptionFilterSchema, listActiveAdmins, listExceptions } from "@/lib/admin-data/exceptions";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { flagStalledSubscriptions } from "@/lib/subscriptions/core";
import { ActionForm } from "../_components/action-form";
import { dateTime, IndexTable, Page, Pager, StatusBadge, smallInputCls } from "../_components/ui";
import { assignExceptionAction, resolveExceptionAction } from "./actions";

export const instant = false;

const TABS = [
  { value: "active", label: "Open and in progress" },
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "resolved", label: "Resolved" },
  { value: "ignored", label: "Ignored" },
] as const;

export default async function ExceptionsPage({ searchParams }: PageProps<"/admin/exceptions">) {
  const { admin } = await requireAdmin("exceptions:resolve");
  const raw = await searchParams;
  const f = exceptionFilterSchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );
  const db = getDb();
  // No scheduler: subscriptions stuck in "Starting" are raised here when staff look.
  await flagStalledSubscriptions(db);
  const [{ rows, hasMore, page }, admins] = await Promise.all([listExceptions(db, f), listActiveAdmins(db)]);
  const current = f.status ?? "active";
  return (
    <Page
      title="Exceptions"
      width="wide"
      subtitle="Anything that went wrong with an order (a failed email, an oversold item, a failed refund), plus replacements and support items. Assign it, then resolve it with a note."
    >
      <IndexTable
        tabs={TABS.map((t) => ({
          label: t.label,
          href: t.value === "active" ? "/admin/exceptions" : `/admin/exceptions?status=${t.value}`,
          active: current === t.value,
        }))}
        headings={["Exception", "Order", "Created", "Assigned to", "Actions"]}
        empty={{ title: "Nothing here", description: "No exceptions in this view." }}
        footer={
          <Pager page={page} hasMore={hasMore} path="/admin/exceptions" params={{ status: f.status }} />
        }
      >
        {rows.map((e) => {
          const closed = e.status === "resolved" || e.status === "ignored";
          return (
            <TableRow key={e.id} className="align-top">
              <TableCell className="max-w-md whitespace-normal">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={e.status} />
                  <span className="font-semibold">
                    {e.stage}: {e.kind}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{e.message}</p>
              </TableCell>
              <TableCell>
                {e.orderId ? (
                  <Link href={`/admin/orders/${e.orderId}`} className="font-semibold hover:underline">
                    {e.orderNumber}
                  </Link>
                ) : null}
              </TableCell>
              <TableCell className="whitespace-normal text-muted-foreground">
                {dateTime(e.createdAt)}
                {e.attempts > 0 ? `, ${e.attempts} attempts` : ""}
              </TableCell>
              <TableCell>{e.assigneeName ?? "Nobody"}</TableCell>
              <TableCell className="whitespace-normal">
                {closed ? (
                  <p className="text-muted-foreground">
                    Closed {dateTime(e.resolvedAt)}: {e.resolution}
                  </p>
                ) : (
                  <div className="flex flex-col gap-3">
                    <ActionForm
                      action={assignExceptionAction}
                      submit="Assign"
                      className="flex flex-wrap items-center gap-2"
                    >
                      <input type="hidden" name="id" value={e.id} />
                      <select
                        name="assignTo"
                        defaultValue={e.assignedTo ?? "me"}
                        aria-label="Assign to"
                        className={smallInputCls}
                      >
                        <option value="me">Me ({admin.name})</option>
                        {admins
                          .filter((a) => a.id !== admin.id)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} ({a.role})
                            </option>
                          ))}
                        <option value="none">Nobody</option>
                      </select>
                    </ActionForm>
                    <ActionForm
                      action={resolveExceptionAction}
                      submit="Close"
                      className="flex flex-wrap items-center gap-2"
                    >
                      <input type="hidden" name="id" value={e.id} />
                      <select name="outcome" aria-label="Outcome" className={smallInputCls}>
                        <option value="resolved">Resolved</option>
                        <option value="ignored">Ignore</option>
                      </select>
                      <Input
                        name="note"
                        required
                        maxLength={1000}
                        placeholder="Resolution note"
                        aria-label="Resolution note"
                        className="min-w-48 flex-1"
                      />
                    </ActionForm>
                  </div>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </IndexTable>
    </Page>
  );
}
