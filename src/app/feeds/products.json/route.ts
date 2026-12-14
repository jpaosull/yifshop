// The open product catalogue: every product shown in each market, in full, as JSON. ?market=ie for one
// market (src/lib/discoverability/feeds.ts).
import { connection } from "next/server";
import { siteUrl } from "@/app/_brand/site";
import { getDb } from "@/lib/db";
import { catalogueLastModified } from "@/lib/discoverability/catalogue";
import { loadCatalogueFeed } from "@/lib/discoverability/feeds";
import { cleanFileUrl, fileResponse, publicFileLimited } from "@/lib/discoverability/http";
import { getMarket } from "@/lib/markets";

export async function GET(req: Request): Promise<Response> {
  const redirect = cleanFileUrl(req, ["market"]);
  if (redirect) return redirect;
  await connection();
  const db = getDb();
  const limited = await publicFileLimited(db, req);
  if (limited) return limited;
  const wanted = new URL(req.url).searchParams.get("market");
  const market = wanted === null ? null : getMarket(wanted);
  if (wanted !== null && !market)
    return fileResponse(JSON.stringify({ error: "unknown_market" }), "application/json", { status: 404 });
  const [feed, modified] = await Promise.all([
    loadCatalogueFeed(db, siteUrl(), market ? { markets: [market.code] } : {}),
    catalogueLastModified(db),
  ]);
  return fileResponse(JSON.stringify(feed), "application/json; charset=utf-8", { lastModified: modified });
}
