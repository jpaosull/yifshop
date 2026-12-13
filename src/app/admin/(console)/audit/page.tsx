import { FilterIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { auditFilterSchema, listAudit } from "@/lib/admin-data/exceptions";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { dateTime, IndexTable, Page, Pager } from "../_components/ui";

export const instant = false;

function json(v: unknown): string {
  return v === null || v === undefined ? "" : JSON.stringify(v, null, 2);
}

export default async function AuditPage({ searchParams }: PageProps<"/admin/audit">) {
  await requireAdmin("audit:read");
  const raw = await searchParams;
  const f = auditFilterSchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );
  const { rows, hasMore, page } = await listAudit(getDb(), f);
  return (
    <Page
      title="Audit log"
      subtitle="Every admin change, newest first. Rows can't be edited or deleted. Secrets are never recorded."
      width="wide"
    >
      <IndexTable
        toolbar={
          <form className="flex flex-wrap items-center gap-2">
            <Input
              name="actor"
              defaultValue={f.actor}
              placeholder="Actor (name, email or id)"
              aria-label="Actor"
              className="w-64"
            />
            <Input
              name="action"
              defaultValue={f.action}
              placeholder="Action, e.g. price.set"
              aria-label="Action"
              className="w-56"
            />
            <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <span aria-hidden>From</span>
              <Input type="date" name="from" defaultValue={f.from} aria-label="From" className="w-40" />
            </div>
            <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <span aria-hidden>To</span>
              <Input type="date" name="to" defaultValue={f.to} aria-label="To" className="w-40" />
            </div>
            <Button type="submit" variant="outline">
              <FilterIcon data-icon="inline-start" />
              Filter
            </Button>
          </form>
        }
        headings={["When", "Actor", "Action", "Target", "Change"]}
        empty={{ title: "No entries match" }}
        footer={
          <Pager
            page={page}
            hasMore={hasMore}
            path="/admin/audit"
            params={{ actor: f.actor, action: f.action, from: f.from, to: f.to }}
          />
        }
      >
        {rows.map((r) => (
          <TableRow key={r.id} className="align-top">
            <TableCell className="whitespace-nowrap">{dateTime(r.at)}</TableCell>
            <TableCell>
              {r.actorEmail ?? r.actorId ?? ""}
              <div className="text-xs text-muted-foreground">
                {r.actorType}
                {r.via ? ` via API token "${r.via.name}"` : ""}
              </div>
            </TableCell>
            <TableCell className="font-mono text-xs">{r.action}</TableCell>
            <TableCell className="text-xs">
              {r.targetType}
              <div className="font-mono text-muted-foreground">{r.targetId}</div>
            </TableCell>
            <TableCell>
              {r.before || r.after ? (
                <details>
                  <summary className="cursor-pointer text-xs">Show</summary>
                  <div className="mt-1 grid gap-2 sm:grid-cols-2">
                    <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs">{`before\n${json(r.before)}`}</pre>
                    <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs">{`after\n${json(r.after)}`}</pre>
                  </div>
                </details>
              ) : null}
            </TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
