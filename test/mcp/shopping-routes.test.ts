// The routes around the shopping MCP server: /api/mcp/shop is off unless the owner turns it on, and an
// assistant's checkout link (/<market>/cart/open/<token>) sets the cart cookie and goes to checkout.
import { describe, expect, it, vi } from "vitest";
import { addLine, createCart, findCart } from "@/lib/cart/cart";
import { cartCookieName, currentCart, savedCart, switchToSavedCart } from "@/lib/cart/session";
import { getMarket } from "@/lib/markets";
import { callShoppingTool } from "@/lib/mcp/shopping";
import { richProduct } from "../discoverability/helpers";
import { testDb, uid } from "../support/db";

const h = vi.hoisted(() => ({ db: null as unknown, jar: new Map<string, string>() }));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name) } : undefined),
    set: (name: string, value: string) => void h.jar.set(name, value),
    delete: (name: string) => void h.jar.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/auth/customer", () => ({ getCurrentCustomer: async () => null }));
const db = testDb();
h.db = db;

const shopRoute = await import("@/app/api/mcp/shop/route");
const CART_COOKIE = cartCookieName(getMarket("ie")!);
const openRoute = await import("@/app/[market]/cart/open/[token]/route");

const ip = () => `2001:db8:${uid().slice(0, 4)}:${uid().slice(0, 4)}::1`;

describe("/api/mcp/shop", () => {
  it("is off by default (discoverability.shoppingAgents)", async () => {
    const res = await shopRoute.POST(
      new Request("http://localhost/api/mcp/shop", { method: "POST", body: "{}" }),
    );
    expect(res.status).toBe(404);
    expect(shopRoute.OPTIONS().headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("/<market>/cart/open/<token>", () => {
  const open = (market: string, token: string) =>
    openRoute.GET(
      new Request(`https://shop.example/${market}/cart/open/${token}`, {
        headers: { "x-forwarded-for": ip() },
      }),
      { params: Promise.resolve({ market, token }) },
    );

  it("opens the assistant's cart at checkout in this browser", async () => {
    const p = await richProduct(db);
    const made = await callShoppingTool({ db, origin: "https://shop.example", ip: ip() }, "create_cart", {
      market: "ie",
      items: [{ sku: p.sku, quantity: 1 }],
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const token = (made.data as { checkoutUrl: string }).checkoutUrl.split("/").pop()!;

    h.jar.clear();
    const res = await open("ie", token);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://shop.example/ie/checkout");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const [cookie] = [...h.jar.values()];
    expect(cookie).toBeDefined();
    const cart = await findCart(db, "IE", { token: cookie!, customerId: null });
    expect(cart).not.toBeNull();
  });

  it("keeps a cart the visitor already had: put aside, offered back from the cart page", async () => {
    const mine = await richProduct(db);
    const { cart: earlier, token: earlierToken } = await createCart(db, {
      country: "IE",
      currency: "EUR",
      customerId: null,
    });
    const added = await addLine(db, earlier, {
      productSlug: mine.slug,
      sku: mine.sku,
      quantity: 2,
      answers: {},
    });
    expect(added.ok).toBe(true);
    h.jar.clear();
    h.jar.set(CART_COOKIE, earlierToken);

    const p = await richProduct(db);
    const made = await callShoppingTool({ db, origin: "https://shop.example", ip: ip() }, "create_cart", {
      market: "ie",
      items: [{ sku: p.sku, quantity: 1 }],
    });
    if (!made.ok) throw new Error(made.error);
    const res = await open("ie", (made.data as { checkoutUrl: string }).checkoutUrl.split("/").pop()!);
    // To the cart, where both are in view, rather than straight to checkout.
    expect(res.headers.get("location")).toBe("https://shop.example/ie/cart");
    const ie = getMarket("ie")!;
    expect(h.jar.get(CART_COOKIE)).not.toBe(earlierToken);
    expect(await savedCart(db, ie)).toEqual({ items: 2 });

    // Switching swaps the two: the earlier cart is back, the assistant's is put aside in turn.
    expect(await switchToSavedCart(db, ie)).toBe(true);
    expect(h.jar.get(CART_COOKIE)).toBe(earlierToken);
    expect((await currentCart(db, ie))?.id).toBe(earlier.id);
    expect(await savedCart(db, ie)).toEqual({ items: 1 });
  });

  it("sends a link that doesn't work to the cart with the reason", async () => {
    const res = await open("ie", "a".repeat(43));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://shop.example/ie/cart?link=invalid");
    expect((await open("zz", "a".repeat(43))).status).toBe(404);
  });
});
