// The newsletter in the admin: counts, the list, staff unsubscribing someone who asked, and the export of
// current subscribers. Export and unsubscribe run through runAdminMutation (role check + audit row). Audit
// rows hold counts and ids, never the email addresses.
import { and, count, desc, eq, ilike, type SQL } from "drizzle-orm";
import { z } from "zod";
import { type NewsletterStatus, newsletterSubscribers, type StoreExecutor, type StoreTx } from "@/db";
import { likeTerm, UserError } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { unsubscribeEmail } from "./service";

const PAGE_SIZE = 50;

export type NewsletterCounts = Record<NewsletterStatus, number>;

export async function newsletterCounts(db: StoreExecutor): Promise<NewsletterCounts> {
  const rows = await db
    .select({ status: newsletterSubscribers.status, n: count() })
    .from(newsletterSubscribers)
    .groupBy(newsletterSubscribers.status);
  const out: NewsletterCounts = { pending: 0, subscribed: 0, unsubscribed: 0 };
  for (const r of rows) out[r.status] = Number(r.n);
  return out;
}

export async function listSubscribers(
  db: StoreExecutor,
  opts: { status?: NewsletterStatus; q?: string; page?: number } = {},
) {
  const page = Math.max(1, opts.page ?? 1);
  const q = opts.q?.trim();
  const where: SQL[] = [];
  if (opts.status) where.push(eq(newsletterSubscribers.status, opts.status));
  if (q) where.push(ilike(newsletterSubscribers.email, likeTerm(q)));
  const rows = await db
    .select({
      id: newsletterSubscribers.id,
      email: newsletterSubscribers.email,
      status: newsletterSubscribers.status,
      market: newsletterSubscribers.market,
      source: newsletterSubscribers.source,
      subscribedAt: newsletterSubscribers.subscribedAt,
      unsubscribedAt: newsletterSubscribers.unsubscribedAt,
      updatedAt: newsletterSubscribers.updatedAt,
    })
    .from(newsletterSubscribers)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(newsletterSubscribers.updatedAt))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE, page };
}

type Ctx<S extends z.ZodType> = { tx: StoreTx; input: z.output<S> };

export type SubscriberExportRow = {
  email: string;
  market: string;
  source: string;
  subscribedAt: Date | null;
  consentText: string;
};

export const exportSubscribersSpec = {
  action: "newsletter.export",
  permission: "newsletter:export",
  input: z.object({}),
} satisfies MutationSpec<z.ZodType>;

/** Everyone currently subscribed, with when and how they agreed. Pending and unsubscribed are left out. */
export async function exportSubscribers({
  tx,
}: Ctx<typeof exportSubscribersSpec.input>): Promise<MutationOutcome<SubscriberExportRow[]>> {
  const rows = await tx
    .select({
      email: newsletterSubscribers.email,
      market: newsletterSubscribers.market,
      source: newsletterSubscribers.source,
      subscribedAt: newsletterSubscribers.subscribedAt,
      consentText: newsletterSubscribers.consentText,
    })
    .from(newsletterSubscribers)
    .where(eq(newsletterSubscribers.status, "subscribed"))
    .orderBy(newsletterSubscribers.subscribedAt);
  return {
    target: { type: "newsletter", id: "subscribers" },
    after: { exported: rows.length },
    result: rows,
  };
}

/** A spreadsheet cell, quoted, and defused so a spreadsheet never runs it as a formula. */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function subscribersCsv(rows: SubscriberExportRow[]): string {
  const head = ["email", "market", "source", "subscribed_at", "consent_text"];
  const lines = rows.map((r) =>
    [r.email, r.market, r.source, r.subscribedAt?.toISOString() ?? "", r.consentText].map(csvCell).join(","),
  );
  return `${[head.join(","), ...lines].join("\r\n")}\r\n`;
}

export const adminUnsubscribeSpec = {
  action: "newsletter.unsubscribe",
  permission: "newsletter:manage",
  input: z.object({ subscriberId: z.uuid() }),
} satisfies MutationSpec<z.ZodType>;

/** Staff unsubscribe someone who asked by other means (email, phone). Logged as source "admin". */
export async function adminUnsubscribe({
  tx,
  input,
}: Ctx<typeof adminUnsubscribeSpec.input>): Promise<MutationOutcome<void>> {
  const [row] = await tx
    .select({ email: newsletterSubscribers.email, status: newsletterSubscribers.status })
    .from(newsletterSubscribers)
    .where(eq(newsletterSubscribers.id, input.subscriberId))
    .limit(1);
  if (!row) throw new UserError("Subscriber not found");
  await unsubscribeEmail(tx, row.email, "admin");
  return {
    target: { type: "newsletter_subscriber", id: input.subscriberId },
    before: { status: row.status },
    after: { status: "unsubscribed" },
    result: undefined,
  };
}
