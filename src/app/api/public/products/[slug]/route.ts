// Public read-only API, version 1: one product in full (src/lib/discoverability/public-api.ts).
import { siteUrl } from "@/app/_brand/site";
import { getDb } from "@/lib/db";
import { apiPreflight, publicApiLimited } from "@/lib/discoverability/http";
import { getProductApi } from "@/lib/discoverability/public-api";

export async function GET(req: Request, ctx: RouteContext<"/api/public/products/[slug]">): Promise<Response> {
  const { slug } = await ctx.params;
  const db = getDb();
  return (await publicApiLimited(db, req)) ?? getProductApi(db, new URL(req.url), slug, siteUrl());
}

export function OPTIONS(): Response {
  return apiPreflight();
}
