// The shop's own llms.txt (https://llmstxt.org): what it sells, where, and how to read more, from live data
// (src/lib/discoverability/llms.ts). The template's developer docs are in the repository's llms.txt instead.
import { connection } from "next/server";
import { siteUrl } from "@/app/_brand/site";
import { getDb } from "@/lib/db";
import { catalogueLastModified } from "@/lib/discoverability/catalogue";
import { fileResponse } from "@/lib/discoverability/http";
import { buildShopLlmsTxt } from "@/lib/discoverability/llms";
import { policyTexts } from "@/lib/discoverability/policies";
import { loadShopData } from "@/lib/discoverability/shop-data";
import { DEFAULT_MARKET, MARKETS } from "@/lib/markets";

export async function GET(): Promise<Response> {
  await connection();
  const db = getDb();
  const origin = siteUrl();
  const [data, policies, modified] = await Promise.all([
    loadShopData(db, origin),
    policyTexts(MARKETS[DEFAULT_MARKET], origin),
    catalogueLastModified(db),
  ]);
  return fileResponse(buildShopLlmsTxt(data, policies), "text/plain; charset=utf-8", {
    lastModified: modified,
  });
}
