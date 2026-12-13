// Data export for the signed-in customer (right of access). GET only, no side effects.
import { headers } from "next/headers";
import { getCustomerAuth } from "@/lib/auth/customer";
import { getDb } from "@/lib/db";
import { exportAccountData } from "@/lib/db/account";
import { shop } from "@/shop.config";

export async function GET(): Promise<Response> {
  const session = await getCustomerAuth().api.getSession({ headers: await headers() });
  if (!session) return Response.json({ error: "Sign in required" }, { status: 401 });
  const data = await exportAccountData(getDb(), session.user.id);
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${shop.id}-account.json"`,
      "Cache-Control": "private, no-store",
    },
  });
}
