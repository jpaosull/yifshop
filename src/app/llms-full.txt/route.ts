// The shop's llms-full.txt: llms.txt with every product in full and the policies' text
// (src/lib/discoverability/llms.ts).
import { connection } from "next/server";
import { siteUrl } from "@/app/_brand/site";
import { getDb } from "@/lib/db";
import { catalogueLastModified } from "@/lib/discoverability/catalogue";
import { cleanFileUrl, fileResponse, publicFileLimited } from "@/lib/discoverability/http";
import { buildShopLlmsFull } from "@/lib/discoverability/llms";
import { policyTexts } from "@/lib/discoverability/policies";
import { loadShopData } from "@/lib/discoverability/shop-data";
import { MARKET_CODES, MARKETS } from "@/lib/markets";

export async function GET(req: Request): Promise<Response> {
  const redirect = cleanFileUrl(req);
  if (redirect) return redirect;
  await connection();
  const db = getDb();
  const limited = await publicFileLimited(db, req);
  if (limited) return limited;
  const origin = siteUrl();
  const [data, modified, ...policies] = await Promise.all([
    loadShopData(db, origin),
    catalogueLastModified(db),
    ...MARKET_CODES.map(async (market) => ({ market, texts: await policyTexts(MARKETS[market], origin) })),
  ]);
  return fileResponse(buildShopLlmsFull(data, policies), "text/plain; charset=utf-8", {
    lastModified: modified,
  });
}
