// What an AI agent may do on this shop: the feeds and public API, limits, buying, reporting problems
// (src/lib/discoverability/llms.ts buildAgentsMd).
import { siteUrl } from "@/app/_brand/site";
import { discoverability } from "@/lib/discoverability/config";
import { fileResponse } from "@/lib/discoverability/http";
import { buildAgentsMd } from "@/lib/discoverability/llms";

export function GET(): Response {
  return fileResponse(buildAgentsMd(siteUrl(), discoverability()), "text/markdown; charset=utf-8");
}
