// Search and AI (docs/discoverability.md): a checklist of what helps search engines and AI assistants find
// and describe the shop's products, counted from live data (src/lib/discoverability/readiness.ts), with links
// to fix each item, and the shop's public files for machines.
import Link from "next/link";
import { siteUrl } from "@/app/_brand/site";
import { Progress } from "@/components/ui/progress";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { SHOPPING_MCP_PATH, shoppingAgentsEnabled } from "@/lib/discoverability/config";
import { type ReadinessCheck, readinessReport } from "@/lib/discoverability/readiness";
import { MARKET_CODES, MARKETS } from "@/lib/markets";
import { Badge, linkCls, Page, Section } from "../_components/ui";

export const instant = false;

const STATUS = {
  ok: { tone: "success", label: "Done" },
  todo: { tone: "warning", label: "To do" },
  info: { tone: "neutral", label: "Setting" },
} as const;

function CheckRow({ check }: { check: ReadinessCheck }) {
  const s = STATUS[check.status];
  const pct =
    check.total !== undefined && check.total > 0 && check.done !== undefined
      ? Math.floor((check.done / check.total) * 100)
      : null;
  return (
    <li className="flex flex-col gap-2 border-b py-4 last:border-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{check.title}</h3>
        <div className="flex items-center gap-2">
          {pct !== null ? <span className="text-sm tabular-nums text-muted-foreground">{pct}%</span> : null}
          <Badge tone={s.tone}>{s.label}</Badge>
        </div>
      </div>
      {pct !== null ? <Progress value={pct} aria-label={`${check.title}: ${pct}%`} /> : null}
      <p className="text-sm text-muted-foreground">{check.detail}</p>
      {check.items && check.items.length > 0 ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {check.items.map((i) => (
            <li key={i.href + i.label}>
              <Link href={i.href} className={linkCls}>
                {i.label}
              </Link>
            </li>
          ))}
          {check.more ? <li className="text-muted-foreground">and {check.more} more</li> : null}
        </ul>
      ) : null}
      {check.fix ? (
        <p className="text-sm">
          <Link href={check.fix.href} className={linkCls}>
            {check.fix.label}
          </Link>
        </p>
      ) : null}
    </li>
  );
}

export default async function DiscoverabilityPage() {
  await requireAdmin("catalogue:read");
  const origin = siteUrl();
  const report = await readinessReport(getDb(), { origin });
  const todo = report.checks.filter((c) => c.status === "todo").length;
  const files = [
    { href: "/llms.txt", label: "llms.txt", note: "The shop in brief for AI assistants" },
    { href: "/llms-full.txt", label: "llms-full.txt", note: "Every product in full, and the policies" },
    { href: "/agents.md", label: "agents.md", note: "What AI agents may do here" },
    { href: "/feeds/products.json", label: "products.json", note: "The open product catalogue" },
    ...MARKET_CODES.map((c) => ({
      href: `/feeds/google/${c}.xml`,
      label: `google/${c}.xml`,
      note: `Google Merchant Center feed, ${MARKETS[c].name}`,
    })),
    { href: "/api/public/products", label: "Public API", note: "Read-only product search, version 1" },
    ...(shoppingAgentsEnabled()
      ? [
          {
            href: SHOPPING_MCP_PATH,
            label: "Shopping MCP server",
            note: "For customers' AI assistants: add it to Claude as a custom connector",
          },
        ]
      : []),
    { href: "/sitemap.xml", label: "sitemap.xml", note: "Every public page, with its market versions" },
    { href: "/robots.txt", label: "robots.txt", note: "Which crawlers may read what" },
  ];
  return (
    <Page
      title="Search and AI"
      subtitle={`How well search engines and AI assistants can find and describe your ${report.liveProducts} live product${report.liveProducts === 1 ? "" : "s"}. ${todo === 0 ? "Nothing to do." : `${todo} thing${todo === 1 ? "" : "s"} to look at.`}`}
    >
      <Section title="Checklist">
        <ul className="-my-4 flex flex-col">
          {report.checks.map((c) => (
            <CheckRow key={c.key} check={c} />
          ))}
        </ul>
      </Section>
      <Section
        title="Your shop's public files"
        description="Built from live data each time they are read. Search engines, Google Merchant Center and AI tools read these."
      >
        <ul className="flex flex-col gap-2 text-sm">
          {files.map((f) => (
            <li key={f.href} className="flex flex-wrap gap-x-2">
              <a href={f.href} className={linkCls} target="_blank" rel="noreferrer">
                {f.label}
              </a>
              <span className="text-muted-foreground">{f.note}</span>
              <span className="font-mono text-xs text-muted-foreground">
                {origin}
                {f.href}
              </span>
            </li>
          ))}
        </ul>
      </Section>
    </Page>
  );
}
