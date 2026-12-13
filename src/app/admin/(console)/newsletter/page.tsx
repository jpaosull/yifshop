import { DownloadIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listSubscribers, NEWSLETTER_CONSENT_TEXT, newsletterCounts } from "@/lib/newsletter";
import { ActionForm } from "../_components/action-form";
import { dateTime, IndexTable, Page, Pager, Section, StatusBadge, sp } from "../_components/ui";
import { adminUnsubscribeAction } from "./actions";

export const instant = false;

const STATUSES = ["subscribed", "pending", "unsubscribed"] as const;

const label = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default async function NewsletterPage({ searchParams }: PageProps<"/admin/newsletter">) {
  const { admin } = await requireAdmin("newsletter:read");
  const params = await searchParams;
  const q = sp(params.q)?.trim().slice(0, 100) || undefined;
  const statusParam = sp(params.status);
  const status = STATUSES.find((s) => s === statusParam);
  const page = Math.max(1, Number.parseInt(sp(params.page) ?? "1", 10) || 1);
  const db = getDb();
  const [counts, { rows, hasMore }] = await Promise.all([
    newsletterCounts(db),
    listSubscribers(db, { q, status, page }),
  ]);
  const canExport = can(admin.role, "newsletter:export");
  const canManage = can(admin.role, "newsletter:manage");
  const tabHref = (s?: string) => {
    const qs = new URLSearchParams();
    if (q) qs.set("q", q);
    if (s) qs.set("status", s);
    const str = qs.toString();
    return str ? `/admin/newsletter?${str}` : "/admin/newsletter";
  };
  return (
    <Page
      title="Newsletter"
      width="wide"
      subtitle={
        <>
          People who agreed to marketing email. Only <strong>subscribed</strong> addresses may be emailed;
          pending ones haven&apos;t confirmed yet. Current wording: &ldquo;{NEWSLETTER_CONSENT_TEXT}&rdquo;
        </>
      }
      secondaryActions={
        canExport ? (
          <form method="post" action="/admin/newsletter/export">
            <Button
              type="submit"
              variant="outline"
              title="Subscribed addresses only, with when and how each agreed. The export is recorded in the audit log."
            >
              <DownloadIcon data-icon="inline-start" />
              Export subscribers (CSV)
            </Button>
          </form>
        ) : null
      }
    >
      <section className="grid gap-3 sm:grid-cols-3" aria-label="Counts">
        {STATUSES.map((s) => (
          <Section key={s} title={label(s)}>
            <p className="text-2xl font-semibold tabular-nums">{counts[s]}</p>
          </Section>
        ))}
      </section>
      {canExport ? (
        <p className="text-xs text-muted-foreground">
          Every email you send must use the unsubscribe link and headers the shop provides.
        </p>
      ) : null}
      <IndexTable
        tabs={[
          { label: "All", href: tabHref(), active: !status },
          ...STATUSES.map((s) => ({
            label: label(s),
            href: tabHref(s),
            active: status === s,
            count: counts[s],
          })),
        ]}
        toolbar={
          <form className="flex w-full max-w-md gap-2">
            {status ? <input type="hidden" name="status" value={status} /> : null}
            <Input name="q" defaultValue={q} placeholder="Email" aria-label="Search subscribers" />
            <Button type="submit" variant="outline">
              <SearchIcon data-icon="inline-start" />
              Search
            </Button>
          </form>
        }
        headings={[
          "Email",
          "Status",
          "Market",
          "Source",
          "Subscribed",
          "Unsubscribed",
          ...(canManage ? [{ label: <span className="sr-only">Actions</span> }] : []),
        ]}
        empty={{ title: "No one matches" }}
        footer={<Pager page={page} hasMore={hasMore} path="/admin/newsletter" params={{ q, status }} />}
      >
        {rows.map((r) => (
          <TableRow key={r.id}>
            <TableCell>{r.email}</TableCell>
            <TableCell>
              <StatusBadge status={r.status} />
            </TableCell>
            <TableCell>{r.market}</TableCell>
            <TableCell>{r.source}</TableCell>
            <TableCell>{dateTime(r.subscribedAt)}</TableCell>
            <TableCell>{dateTime(r.unsubscribedAt)}</TableCell>
            {canManage ? (
              <TableCell className="text-right">
                {r.status === "unsubscribed" ? null : (
                  <ActionForm
                    action={adminUnsubscribeAction}
                    submit="Unsubscribe"
                    confirm={`Unsubscribe ${r.email}?`}
                    className="flex justify-end"
                  >
                    <input type="hidden" name="subscriberId" value={r.id} />
                  </ActionForm>
                )}
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
