// The admin UI kit, shared by every admin screen. Server components built on shadcn/ui (src/components/ui)
// and the admin theme tokens in src/app/globals.css. Use these, and the shadcn components, rather than raw
// colours: no bg-green-100 or text-neutral-500 in pages.
//
// Building blocks: Page (title, back link, actions, width), Section (a titled Card), PageColumns (main +
// aside), IndexTable (a list in a Card with optional filter tabs, toolbar, empty state and footer),
// DescriptionList (label/value pairs), StatusBadge and Badge (tones). The older pieces (PageHeader, Field,
// Table, Pager and the *Cls class strings) are kept and restyled so existing screens keep working.
import type { LucideIcon } from "lucide-react";
import { ArrowLeftIcon, InboxIcon } from "lucide-react";
import Link from "next/link";
import { Children } from "react";
import { Badge as UiBadge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { TableBody, TableHead, TableHeader, TableRow, Table as UiTable } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { shop } from "@/shop.config";

// ---------------------------------------------------------------------------------------------------------
// Class strings for plain elements. Prefer the shadcn components (Input, Select, Textarea, Button) in new
// code; these exist so native <input>, <select>, <textarea> and links in older screens match them.

const controlBase =
  "rounded-lg border border-input bg-background text-sm text-foreground shadow-xs transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20";

/** A full-width text input, select or textarea. */
export const inputCls = cn(controlBase, "min-h-8 w-full min-w-0 px-2.5 py-1");
/** A compact control for filter rows. */
export const smallInputCls = cn(controlBase, "min-h-8 px-2 py-1");
/** An inline text link. */
export const linkCls =
  "font-medium text-foreground underline decoration-foreground/30 underline-offset-2 transition-colors hover:decoration-foreground";
/** A white card with padding. Prefer <Section> (or the shadcn Card) in new code. */
export const cardCls =
  "rounded-xl bg-card p-4 text-sm text-card-foreground shadow-sm ring-1 ring-foreground/10";
/** Header cell of a table inside <Table>. */
export const thCls =
  "h-9 px-3 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground";
/** Body cell of a table inside <Table>. */
export const tdCls = "px-3 py-2.5 align-top";
/** The primary (near-black) button look, for <button> and <Link>. Prefer <Button> in new code. */
export const btnCls = buttonVariants();
/** The secondary (white, bordered) button look. */
export const btnLightCls = buttonVariants({ variant: "outline" });

// ---------------------------------------------------------------------------------------------------------
// Page frame.

type PageWidth = "default" | "wide" | "full";

/**
 * The root of an admin screen: header (back arrow, title, badges, subtitle, actions) and the content below.
 * Renders <main>. The shell centres it at 1000px; `width="wide"` allows 1400px (index tables), "full" all.
 */
export function Page({
  title,
  subtitle,
  back,
  badges,
  primaryAction,
  secondaryActions,
  width = "default",
  className,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  back?: { href: string; label: string };
  /** Shown beside the title, e.g. a StatusBadge. */
  badges?: React.ReactNode;
  /** One primary button (Button, Link with btnCls, or an ActionForm). */
  primaryAction?: React.ReactNode;
  /** Outline buttons or menus shown before the primary action. */
  secondaryActions?: React.ReactNode;
  width?: PageWidth;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <main data-page-width={width} className={cn("flex flex-col gap-4", className)}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          {back ? (
            <Button
              variant="ghost"
              size="icon-sm"
              className="mt-0.5"
              nativeButton={false}
              render={<Link href={back.href} />}
            >
              <ArrowLeftIcon />
              <span className="sr-only">{back.label}</span>
            </Button>
          ) : null}
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight">{title}</h1>
              {badges}
            </div>
            {subtitle ? <p className="max-w-3xl text-sm text-muted-foreground">{subtitle}</p> : null}
          </div>
        </div>
        {primaryAction || secondaryActions ? (
          <div className="flex flex-wrap items-center gap-2">
            {secondaryActions}
            {primaryAction}
          </div>
        ) : null}
      </header>
      {children}
    </main>
  );
}

/** Two columns on wide screens: the main content and a narrower aside (like a product or order page). */
export function PageColumns({ aside, children }: { aside: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
      <div className="flex min-w-0 flex-col gap-4">{aside}</div>
    </div>
  );
}

/** A titled card. `flush` drops the content padding (for a table or list that runs edge to edge). */
export function Section({
  title,
  description,
  action,
  footer,
  flush,
  className,
  children,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  /** Top-right of the header: a small button or link. */
  action?: React.ReactNode;
  /** A footer bar, e.g. a save button or a "View all" link. */
  footer?: React.ReactNode;
  flush?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <Card className={cn(flush && "gap-0 py-0", className)}>
      {title || description || action ? (
        <CardHeader className={cn(flush && "border-b py-3")}>
          {title ? (
            <h2 data-slot="card-title" className="font-heading text-sm leading-snug font-semibold">
              {title}
            </h2>
          ) : null}
          {description ? <CardDescription>{description}</CardDescription> : null}
          {action ? <CardAction>{action}</CardAction> : null}
        </CardHeader>
      ) : null}
      {children ? <CardContent className={cn(flush && "px-0")}>{children}</CardContent> : null}
      {footer ? <CardFooter className="justify-end gap-2">{footer}</CardFooter> : null}
    </Card>
  );
}

/** The legacy page header. New screens use <Page>. */
export function PageHeader({
  title,
  intro,
  back,
  actions,
}: {
  title: string;
  intro?: React.ReactNode;
  back?: { href: string; label: string };
  actions?: React.ReactNode;
}) {
  return (
    <header className="mb-4 flex flex-col gap-1">
      {back ? (
        <Link
          href={back.href}
          className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" aria-hidden />
          {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold tracking-tight">{title}</h1>
        {actions}
      </div>
      {intro ? <p className="max-w-3xl text-sm text-muted-foreground">{intro}</p> : null}
    </header>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Forms.

/**
 * A label wrapping its control (implicit association), with an optional hint. For new forms prefer the
 * shadcn FieldGroup / Field / FieldLabel / FieldDescription from @/components/ui/field.
 */
export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the input is passed in as children, inside the label.
    <label className={cn("flex flex-col gap-1.5 text-sm", className)}>
      <span className="font-medium text-foreground">{label}</span>
      {children}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Badges.

export type BadgeTone = "success" | "warning" | "critical" | "info" | "neutral";
/** Older tone names, still accepted. */
type LegacyTone = "grey" | "green" | "amber" | "red" | "blue";

const LEGACY_TONES: Record<LegacyTone, BadgeTone> = {
  grey: "neutral",
  green: "success",
  amber: "warning",
  red: "critical",
  blue: "info",
};

/** A pill with a tone. For a status value use <StatusBadge>. */
export function Badge({
  tone = "neutral",
  className,
  children,
}: {
  tone?: BadgeTone | LegacyTone;
  className?: string;
  children: React.ReactNode;
}) {
  const variant = tone in LEGACY_TONES ? LEGACY_TONES[tone as LegacyTone] : (tone as BadgeTone);
  return (
    <UiBadge variant={variant} className={className}>
      {children}
    </UiBadge>
  );
}

/** The tone for a status value (orders, payments, products, discounts, admins, exceptions). */
export function statusTone(status: string): BadgeTone {
  switch (status) {
    // Done or live.
    case "live":
    case "delivered":
    case "succeeded":
    case "resolved":
    case "active":
      return "success";
    // Needs someone.
    case "exception":
    case "failed":
      return "critical";
    // Waiting on something.
    case "awaiting_payment":
    case "requires_payment":
    case "held":
    case "paid":
    case "awaiting_checks":
    case "open":
    case "in_progress":
      return "warning";
    // Moving along.
    case "processing":
    case "shipped":
      return "info";
    // Finished without a sale, or off: cancelled, refunded, partially_refunded, disabled, draft, ignored.
    default:
      return "neutral";
  }
}

const humanise = (s: string) => {
  const t = s.replaceAll("_", " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** A status value as a toned pill. `label` overrides the text (e.g. ORDER_STATUS_LABELS[status]). */
export function StatusBadge({ status, label }: { status: string; label?: React.ReactNode }) {
  return <Badge tone={statusTone(status)}>{label ?? humanise(status)}</Badge>;
}

// ---------------------------------------------------------------------------------------------------------
// Tables and lists.

/**
 * The legacy table: a bordered white box around a plain <table> whose cells use thCls / tdCls. New lists use
 * <IndexTable>.
 */
export function Table({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl bg-card shadow-sm ring-1 ring-foreground/10">
      <table className="w-full border-collapse text-sm [&_tbody_tr:hover]:bg-muted/50 [&_tbody_tr:last-child]:border-0 [&_thead]:bg-muted/60 [&_tr]:border-b">
        {children}
      </table>
    </div>
  );
}

export type IndexTableHeading =
  string | { label: React.ReactNode; align?: "start" | "end"; className?: string };

/**
 * A list screen's table, in a Card: optional filter tabs (links) and a toolbar above, the shadcn Table, an
 * empty state when there are no rows, and an optional footer (a <Pager>). Rows are shadcn TableRow /
 * TableCell from @/components/ui/table.
 */
export function IndexTable({
  headings,
  tabs,
  toolbar,
  empty,
  isEmpty,
  footer,
  children,
}: {
  headings: IndexTableHeading[];
  /** Filter views shown as tabs, e.g. All / Unfulfilled / Unpaid. Each is a link. */
  tabs?: { label: string; href: string; active?: boolean; count?: number }[];
  /** A row above the table: a search form, filter selects. */
  toolbar?: React.ReactNode;
  empty?: { title: string; description?: React.ReactNode; icon?: LucideIcon; action?: React.ReactNode };
  /** Defaults to "no children". */
  isEmpty?: boolean;
  footer?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const none = isEmpty ?? Children.count(children) === 0;
  const Icon = empty?.icon ?? InboxIcon;
  return (
    <Card className="gap-0 py-0">
      {tabs?.length ? (
        <nav aria-label="Views" className="flex flex-wrap items-center gap-1 border-b px-2 py-2">
          {tabs.map((t) => (
            <Button
              key={t.href}
              size="sm"
              variant={t.active ? "secondary" : "ghost"}
              nativeButton={false}
              render={<Link href={t.href} aria-current={t.active ? "page" : undefined} />}
            >
              {t.label}
              {t.count != null ? <span className="text-muted-foreground">{t.count}</span> : null}
            </Button>
          ))}
        </nav>
      ) : null}
      {toolbar ? <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">{toolbar}</div> : null}
      {none ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Icon />
            </EmptyMedia>
            <EmptyTitle>{empty?.title ?? "Nothing here yet"}</EmptyTitle>
            {empty?.description ? <EmptyDescription>{empty.description}</EmptyDescription> : null}
          </EmptyHeader>
          {empty?.action ? <EmptyContent>{empty.action}</EmptyContent> : null}
        </Empty>
      ) : (
        <UiTable>
          <TableHeader className="bg-muted/60">
            <TableRow className="hover:bg-transparent">
              {headings.map((h, i) => {
                const head = typeof h === "string" ? { label: h } : h;
                return (
                  <TableHead
                    // biome-ignore lint/suspicious/noArrayIndexKey: headings are a fixed list.
                    key={i}
                    className={cn(
                      "h-9 px-3 text-xs text-muted-foreground",
                      head.align === "end" && "text-right",
                      head.className,
                    )}
                  >
                    {head.label}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody className="[&_td]:px-3 [&_td]:py-2.5">{children}</TableBody>
        </UiTable>
      )}
      {footer ? <div className="flex items-center border-t px-3 py-2 [&>nav]:mt-0">{footer}</div> : null}
    </Card>
  );
}

/** Label/value pairs, e.g. an order's contact details. Values may be any node. */
export function DescriptionList({
  items,
  className,
}: {
  items: { term: React.ReactNode; description: React.ReactNode }[];
  className?: string;
}) {
  return (
    // Stacks term over value in a narrow column (the aside), side by side where there is room.
    <div className="@container">
      <dl
        className={cn(
          "grid gap-x-6 gap-y-1 text-sm @sm:grid-cols-[minmax(7rem,auto)_1fr] @sm:gap-y-3",
          className,
        )}
      >
        {items.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list per render.
          <div key={i} className="contents">
            <dt className="text-muted-foreground">{item.term}</dt>
            <dd className="mb-2 min-w-0 break-words @sm:mb-0">{item.description}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function Pager({
  page,
  hasMore,
  params,
  path,
}: {
  page: number;
  hasMore: boolean;
  params: Record<string, string | undefined>;
  path: string;
}) {
  const href = (p: number) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    if (p > 1) q.set("page", String(p));
    const qs = q.toString();
    return qs ? `${path}?${qs}` : path;
  };
  if (page === 1 && !hasMore) return null;
  return (
    <nav className="mt-3 flex items-center gap-2 text-sm" aria-label="Pages">
      {page > 1 ? (
        <Button variant="outline" size="sm" nativeButton={false} render={<Link href={href(page - 1)} />}>
          Previous
        </Button>
      ) : null}
      <span className="px-1 text-muted-foreground">Page {page}</span>
      {hasMore ? (
        <Button variant="outline" size="sm" nativeButton={false} render={<Link href={href(page + 1)} />}>
          Next
        </Button>
      ) : null}
    </nav>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Helpers.

/** First value of a search param. */
export function sp(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export function dateTime(d: Date | null | undefined): string {
  if (!d) return "";
  return new Intl.DateTimeFormat("en-IE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: shop.timeZone,
  }).format(d);
}
