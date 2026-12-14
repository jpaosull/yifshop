import { ArrowRightIcon, MessageSquareIcon } from "lucide-react";
import Link from "next/link";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { listExceptions } from "@/lib/admin-data/exceptions";
import { listOrders } from "@/lib/admin-data/orders";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { listMarkets } from "@/lib/catalog/markets";
import { getDb } from "@/lib/db";
import { TEMPLATE_VERSION, updateWorkflowUrl } from "@/lib/template/version";
import { shop } from "@/shop.config";
import { TemplateUpdates } from "./_components/template-updates";
import { Badge, Page, Section } from "./_components/ui";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

const count = (n: number, more: boolean) => (more ? `${n}+` : String(n));

function Stat({
  label,
  value,
  href,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  href: string;
  hint: string;
}) {
  return (
    <Link
      href={href}
      className="flex flex-col gap-1 rounded-xl bg-card p-4 text-sm shadow-sm ring-1 ring-foreground/10 transition-colors hover:bg-muted/50"
    >
      <span className="text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </Link>
  );
}

export default async function AdminHome({ searchParams }: PageProps<"/admin">) {
  const { admin } = await requireAdmin("dashboard:view");
  const sp = await searchParams;
  const denied = typeof sp.denied === "string" ? sp.denied : null;
  const db = getDb();
  const canOrders = can(admin.role, "orders:read");
  const canExceptions = can(admin.role, "exceptions:resolve");
  const canMarkets = can(admin.role, "markets:write");
  const [toShip, exceptions, markets] = await Promise.all([
    canOrders ? listOrders(db, { status: "paid" }) : null,
    canExceptions ? listExceptions(db, { status: "active" }) : null,
    canMarkets ? listMarkets(db) : null,
  ]);

  const stats = [
    toShip
      ? {
          label: "Paid, to fulfil",
          value: count(toShip.rows.length, toShip.hasMore),
          href: "/admin/orders?status=paid",
          hint: "Orders waiting to be processed",
        }
      : null,
    exceptions
      ? {
          label: "Open exceptions",
          value: count(exceptions.rows.length, exceptions.hasMore),
          href: "/admin/exceptions",
          hint: "Orders that need a person",
        }
      : null,
    markets
      ? {
          label: "Markets open",
          value: `${markets.filter((m) => m.enabled).length} of ${markets.length}`,
          href: "/admin/markets",
          hint: "Where customers can buy",
        }
      : null,
  ].filter((s) => s !== null);

  const links = [
    { href: "/admin/orders", label: "Orders", show: canOrders },
    { href: "/admin/catalogue", label: "Catalogue", show: can(admin.role, "catalogue:read") },
    { href: "/admin/customers", label: "Customers", show: can(admin.role, "customers:read") },
    { href: "/admin/discounts", label: "Discounts", show: can(admin.role, "discounts:write") },
    { href: "/admin/shipping", label: "Shipping", show: can(admin.role, "shipping:write") },
    { href: "/admin/newsletter", label: "Newsletter", show: can(admin.role, "newsletter:read") },
  ].filter((l) => l.show);

  return (
    <Page
      title={`Hello, ${admin.name}`}
      subtitle={`Overview of ${shop.name}.`}
      badges={<Badge tone="neutral">{admin.role}</Badge>}
    >
      {denied ? (
        <Alert variant="destructive">
          <AlertDescription>Your role ({admin.role}) can&apos;t open that page.</AlertDescription>
        </Alert>
      ) : null}
      {stats.length > 0 ? (
        <section aria-label="Needs attention" className="grid gap-3 sm:grid-cols-3">
          {stats.map((s) => (
            <Stat key={s.label} {...s} />
          ))}
        </section>
      ) : null}
      <Section title="Quick links" description="Jump to the part of the shop you want to work on.">
        <div className="flex flex-wrap gap-2">
          {links.map((l) => (
            <Button key={l.href} variant="outline" nativeButton={false} render={<Link href={l.href} />}>
              {l.label}
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          ))}
        </div>
      </Section>
      {can(admin.role, "api_tokens:manage") ? (
        <Section
          title="Run your shop with Claude"
          description="Ask how sales are going, find an order, add stock or start a sale, by chatting with Claude. It previews every change and asks before making it."
        >
          <div>
            <Button nativeButton={false} render={<Link href="/admin/api-tokens" />}>
              <MessageSquareIcon data-icon="inline-start" />
              Connect Claude
            </Button>
          </div>
        </Section>
      ) : null}
      {can(admin.role, "admins:manage") ? (
        <div id="about" className="scroll-mt-4">
          <Section
            title="About this shop"
            description="Built from the Yifshop template. New template releases arrive as a pull request in your repository."
          >
            <TemplateUpdates version={TEMPLATE_VERSION} workflowUrl={updateWorkflowUrl()} />
          </Section>
        </div>
      ) : null}
    </Page>
  );
}
