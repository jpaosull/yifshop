// Public read-only API, version 1: policies, returns and delivery options (src/lib/discoverability/public-api.ts).
import { siteUrl } from "@/app/_brand/site";
import { getDb } from "@/lib/db";
import { apiPreflight, publicApiLimited } from "@/lib/discoverability/http";
import { policiesApi } from "@/lib/discoverability/public-api";

export async function GET(req: Request): Promise<Response> {
  const db = getDb();
  return (await publicApiLimited(db, req)) ?? policiesApi(db, new URL(req.url), siteUrl());
}

export function OPTIONS(): Response {
  return apiPreflight();
}
