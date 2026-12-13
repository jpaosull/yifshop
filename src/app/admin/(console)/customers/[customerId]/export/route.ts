// Owner-only customer data export (right of access). A POST so it is never triggered by a link or prefetch.
// Runs through runAdminMutation: role check, and the audit row is written in the same transaction as the read.
import { exportCustomer, exportCustomerSpec } from "@/lib/admin-data/customers";
import { UserError } from "@/lib/admin-data/form";
import { ForbiddenError, runAdminMutation } from "@/lib/auth/admin/mutations";
import { getCurrentAdminSession, requestMeta } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";

export async function POST(req: Request, ctx: RouteContext<"/admin/customers/[customerId]/export">) {
  // The admin cookie is SameSite=Strict; this also refuses any cross-origin post outright.
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(req.url).host) {
    return new Response("Forbidden", { status: 403 });
  }
  const s = await getCurrentAdminSession();
  if (s?.stage !== "active") return new Response("Please sign in again", { status: 401 });
  const { customerId } = await ctx.params;
  try {
    const data = await runAdminMutation(
      getDb(),
      s.admin,
      exportCustomerSpec,
      { customerId: decodeURIComponent(customerId) },
      exportCustomer,
      await requestMeta(),
    );
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="customer-export-${data.profile.id.replace(/[^a-zA-Z0-9_-]/g, "")}.json"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    if (err instanceof UserError) return new Response(err.message, { status: 404 });
    throw err;
  }
}
