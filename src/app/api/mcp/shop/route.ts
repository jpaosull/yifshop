// The shopping MCP server for customers' AI assistants (Streamable HTTP, stateless, no sign-in): search,
// products, availability, delivery, policies, and carts the customer opens to pay. Everything is in
// src/lib/mcp/shopping; docs/mcp.md ("For shoppers' AI assistants") explains it. Off unless
// discoverability.shoppingAgents is true in src/shop.config.ts.
//
// src/proxy.ts skips /api: no page CSP, sign-in redirect or bot check here. The per-IP and per-client limits
// are what hold back abuse. Reading the request makes the handler dynamic: never prerendered or cached.
import { siteUrl } from "@/app/_brand/site";
import { getDb } from "@/lib/db";
import { shoppingAgentsEnabled } from "@/lib/discoverability/config";
import { handleShoppingMcpHttp, shoppingMcpPreflight } from "@/lib/mcp/shopping";

/** Seconds the platform lets one call run. */
export const maxDuration = 30;

function handle(request: Request): Promise<Response> {
  return handleShoppingMcpHttp(request, { db: getDb(), enabled: shoppingAgentsEnabled(), origin: siteUrl() });
}

export function POST(request: Request) {
  return handle(request);
}

export function GET(request: Request) {
  return handle(request);
}

export function DELETE(request: Request) {
  return handle(request);
}

export function OPTIONS() {
  return shoppingMcpPreflight();
}
