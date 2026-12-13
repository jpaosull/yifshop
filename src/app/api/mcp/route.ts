// The shop's MCP server (Streamable HTTP, stateless): Claude desktop, claude.ai custom connectors, Claude
// Code and other MCP clients call it with `Authorization: Bearer yfs_...`, an admin API token made in the
// admin (API tokens). Everything is in src/lib/mcp; docs/mcp.md explains it for shop owners.
//
// src/proxy.ts skips /api, so there is no page CSP or sign-in redirect here: the token is the only way in.
// Reading the request (its Authorization header) makes the handler dynamic: never prerendered or cached.
import { getDb } from "@/lib/db";
import { handleMcpHttp } from "@/lib/mcp";
import { env } from "@/lib/security/env";

/** Seconds the platform lets one call run (a product import is the slowest). */
export const maxDuration = 60;

function handle(request: Request): Promise<Response> {
  return handleMcpHttp(request, { db: getDb(), enabled: env.mcpEnabled() });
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
