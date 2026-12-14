// Public read-only API, version 1: products shown in a market (src/lib/discoverability/public-api.ts).
import { siteUrl } from "@/app/_brand/site";
import { getDb } from "@/lib/db";
import { apiPreflight, publicApiLimited } from "@/lib/discoverability/http";
import { listProductsApi } from "@/lib/discoverability/public-api";

export async function GET(req: Request): Promise<Response> {
  const db = getDb();
  return (await publicApiLimited(db, req)) ?? listProductsApi(db, new URL(req.url), siteUrl());
}

export function OPTIONS(): Response {
  return apiPreflight();
}
