// RFC 8058 one-click unsubscribe, the URL in each newsletter's List-Unsubscribe header. Mail apps POST
// `List-Unsubscribe=One-Click` here from their own servers, so there is no Origin check: the signed token
// in the URL is the authority. A GET (someone opening the URL) goes to the page with a button instead, so a
// link scanner never unsubscribes anyone.
import { z } from "zod";
import { getDb } from "@/lib/db";
import { unsubscribeByToken } from "@/lib/newsletter";
import { clientIp } from "@/lib/security/request";

const query = z.object({ token: z.string().min(1).max(200) });

function tokenFrom(req: Request): string | null {
  const parsed = query.safeParse(Object.fromEntries(new URL(req.url).searchParams.entries()));
  return parsed.success ? parsed.data.token : null;
}

export async function POST(req: Request): Promise<Response> {
  const token = tokenFrom(req);
  if (!token) return new Response("Invalid link", { status: 400 });
  let body: FormData | null = null;
  try {
    body = await req.formData();
  } catch {
    body = null;
  }
  if (body?.get("List-Unsubscribe") !== "One-Click") {
    return new Response("Expected List-Unsubscribe=One-Click", { status: 400 });
  }
  const result = await unsubscribeByToken(getDb(), token, { source: "one_click", ip: clientIp(req.headers) });
  if (result === "invalid") return new Response("Invalid link", { status: 400 });
  return new Response("Unsubscribed", {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function GET(req: Request): Promise<Response> {
  const token = tokenFrom(req);
  const page = new URL("/newsletter/unsubscribe", req.url);
  if (token) page.searchParams.set("token", token);
  return new Response(null, {
    status: 303,
    headers: { location: page.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}
