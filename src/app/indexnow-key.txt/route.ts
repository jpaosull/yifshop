// The IndexNow key file (src/lib/discoverability/indexnow.ts): search engines fetch it to check that the
// addresses the shop sends really come from this site. 404 while IndexNow is off.
import { connection } from "next/server";
import { discoverability } from "@/lib/discoverability/config";
import { env } from "@/lib/security/env";

export async function GET(): Promise<Response> {
  // Read when asked, not at build time: the key may come from a secret only the running shop has.
  await connection();
  if (!discoverability().indexNow) return new Response("Not found", { status: 404 });
  return new Response(env.indexNowKey(), {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" },
  });
}
