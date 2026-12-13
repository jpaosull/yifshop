// Owner-only CSV of current newsletter subscribers. A POST so it is never triggered by a link or prefetch.
// Runs through runAdminMutation: role check, and the audit row (a count, not the addresses) is written in
// the same transaction as the read.
import { ForbiddenError, runAdminMutation } from "@/lib/auth/admin/mutations";
import { getCurrentAdminSession, requestMeta } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { exportSubscribers, exportSubscribersSpec, subscribersCsv } from "@/lib/newsletter";
import { shop } from "@/shop.config";

export async function POST(req: Request) {
  // The admin cookie is SameSite=Strict; this also refuses any cross-origin post outright.
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(req.url).host) {
    return new Response("Forbidden", { status: 403 });
  }
  const s = await getCurrentAdminSession();
  if (s?.stage !== "active") return new Response("Please sign in again", { status: 401 });
  try {
    const rows = await runAdminMutation(
      getDb(),
      s.admin,
      exportSubscribersSpec,
      {},
      exportSubscribers,
      await requestMeta(),
    );
    const day = new Date().toISOString().slice(0, 10);
    return new Response(subscribersCsv(rows), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${shop.id}-newsletter-${day}.csv"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    throw err;
  }
}
