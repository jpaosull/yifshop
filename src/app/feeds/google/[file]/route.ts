// Google Merchant Center feed for one market: /feeds/google/ie.xml (src/lib/discoverability/google-feed.ts).
import { connection } from "next/server";
import { siteUrl } from "@/app/_brand/site";
import { getDb } from "@/lib/db";
import { catalogueLastModified } from "@/lib/discoverability/catalogue";
import { loadGoogleFeed } from "@/lib/discoverability/feeds";
import { googleFeedXml } from "@/lib/discoverability/google-feed";
import { cleanFileUrl, fileResponse, publicFileLimited } from "@/lib/discoverability/http";
import { getMarket } from "@/lib/markets";

export async function GET(req: Request, ctx: RouteContext<"/feeds/google/[file]">): Promise<Response> {
  const { file } = await ctx.params;
  const market = getMarket(/^([a-z]{2})\.xml$/.exec(file)?.[1] ?? "");
  if (!market) return new Response("Not found", { status: 404 });
  const redirect = cleanFileUrl(req);
  if (redirect) return redirect;
  await connection();
  const db = getDb();
  const limited = await publicFileLimited(db, req);
  if (limited) return limited;
  const origin = siteUrl();
  const [feed, modified] = await Promise.all([loadGoogleFeed(db, market, origin), catalogueLastModified(db)]);
  return fileResponse(googleFeedXml(feed.items, market, origin), "application/xml; charset=utf-8", {
    lastModified: modified,
  });
}
