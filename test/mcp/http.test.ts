// /api/mcp end to end: real JSON-RPC through the route handler (the SDK's Streamable HTTP transport),
// the bearer token check, the per-token rate limit and the kill switch.
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { rateLimits } from "@/db";
import { handleMcpHttp } from "@/lib/mcp";
import { RATE_LIMITS } from "@/lib/security/rate-limit";
import { newLocation, trackedVariant } from "../inventory/helpers";
import { db, makeToken, signedUpAdmin } from "./helpers";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
h.db = db;

const { POST, GET } = await import("@/app/api/mcp/route");

const URL_ = "http://localhost:3000/api/mcp";
let nextId = 1;

function rpc(token: string | null, method: string, params: unknown = {}, ip = "192.0.2.10") {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2025-06-18",
    "x-forwarded-for": ip,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(URL_, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
}

/** The JSON-RPC message in a response, whether sent as JSON or as one SSE event. */
async function message(res: Response): Promise<any> {
  const text = await res.text();
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const data = text
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .join("");
    return JSON.parse(data);
  }
  return JSON.parse(text);
}

const INIT = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "vitest", version: "1" },
};

describe("/api/mcp", () => {
  it("answers 401 with a WWW-Authenticate challenge without a valid token", async () => {
    const res = await POST(rpc(null, "initialize", INIT, "192.0.2.21"));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer /);
    const bad = await POST(rpc(`yfs_${"b".repeat(43)}`, "initialize", INIT, "192.0.2.21"));
    expect(bad.status).toBe(401);
  });

  it("initializes, lists the token's tools, reads, previews and confirms a stock change", async () => {
    const owner = await signedUpAdmin();
    const { token } = await makeToken(owner, ["inventory:write"]);

    const init = await POST(rpc(token, "initialize", INIT));
    expect(init.status).toBe(200);
    expect(init.headers.get("cache-control")).toBe("no-store");
    const initMsg = await message(init);
    expect(initMsg.result.serverInfo.name).toContain("shop");
    expect(initMsg.result.instructions).toContain("customer_provided");

    const list = await message(await POST(rpc(token, "tools/list")));
    const names = list.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain("shop_overview");
    expect(names).toContain("adjust_stock");
    expect(names).not.toContain("ship_order");
    const adjust = list.result.tools.find((t: { name: string }) => t.name === "adjust_stock");
    expect(adjust.inputSchema.properties.confirm).toBeDefined();
    expect(adjust.annotations.readOnlyHint).toBe(false);

    const overview = await message(
      await POST(rpc(token, "tools/call", { name: "shop_overview", arguments: {} })),
    );
    expect(overview.result.isError).toBe(false);
    expect(JSON.parse(overview.result.content[0].text).you.admin).toBe(owner.name);

    const loc = await newLocation(db);
    const v = await trackedVariant(db, { [loc]: 3 });
    const args = { sku: v.sku, location: loc, delta: 2, note: "Found two" };
    const preview = await message(
      await POST(rpc(token, "tools/call", { name: "adjust_stock", arguments: args })),
    );
    const previewed = JSON.parse(preview.result.content[0].text);
    expect(previewed.status).toBe("preview");
    const skipped = await message(
      await POST(rpc(token, "tools/call", { name: "adjust_stock", arguments: { ...args, confirm: true } })),
    );
    expect(skipped.result.isError).toBe(true);
    const done = await message(
      await POST(
        rpc(token, "tools/call", {
          name: "adjust_stock",
          arguments: { ...args, confirm: true, previewToken: previewed.previewToken },
        }),
      ),
    );
    expect(JSON.parse(done.result.content[0].text)).toMatchObject({ status: "done" });

    const refused = await message(
      await POST(rpc(token, "tools/call", { name: "ship_order", arguments: { order: "X" } })),
    );
    // Not listed for this token, so the SDK or the tool layer refuses it.
    expect(refused.error ?? refused.result?.isError).toBeTruthy();
  });

  it("limits calls per token", async () => {
    const owner = await signedUpAdmin();
    const made = await makeToken(owner);
    await db.insert(rateLimits).values({
      key: `api-token:${made.id}`,
      count: RATE_LIMITS.apiTokenRequestsPerToken.limit,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const res = await POST(rpc(made.token, "tools/list"));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    await db.delete(rateLimits).where(eq(rateLimits.key, `api-token:${made.id}`));
  });

  it("never locks out a valid token from an address others have failed from", async () => {
    const owner = await signedUpAdmin();
    const { token } = await makeToken(owner);
    const ip = "192.0.2.77";
    await db
      .insert(rateLimits)
      .values({
        key: `api-token-fail:ip:${ip}`,
        count: RATE_LIMITS.apiTokenFailuresPerIp.limit + 5,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .onConflictDoUpdate({
        target: rateLimits.key,
        set: { count: RATE_LIMITS.apiTokenFailuresPerIp.limit + 5, expiresAt: new Date(Date.now() + 60_000) },
      });
    expect((await POST(rpc(token, "initialize", INIT, ip))).status).toBe(200);
    // A wrong token from there is still refused as rate limited.
    expect((await POST(rpc(`yfs_${"c".repeat(43)}`, "initialize", INIT, ip))).status).toBe(429);
    await db.delete(rateLimits).where(eq(rateLimits.key, `api-token-fail:ip:${ip}`));
  });

  it("answers 405 to GET (stateless: no server-sent stream) and 404 when switched off", async () => {
    const owner = await signedUpAdmin();
    const { token } = await makeToken(owner);
    const get = await GET(
      new Request(URL_, { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" } }),
    );
    expect(get.status).toBe(405);
    const off = await handleMcpHttp(rpc(token, "initialize", INIT), { db, enabled: false });
    expect(off.status).toBe(404);
  });
});
