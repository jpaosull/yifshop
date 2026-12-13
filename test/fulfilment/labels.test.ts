// Shipping labels: the Code 128 encoder, the printable address label routes (access, content, escaping),
// and carrier labels bought and voided through the fake provider, including the no-double-buy rule when the
// provider's answer is lost. No real carrier is ever called.
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { fulfilments, orders, productVariants, shippingLabels } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import type { AdminRole } from "@/lib/auth/admin/roles";
import type { AdminSessionView } from "@/lib/auth/admin/service";
import type { StoreDb } from "@/lib/db";
import {
  CODE128_PATTERNS,
  code128BModules,
  code128BSvg,
  code128BValues,
  isCode128B,
} from "@/lib/fulfilment/barcode";
import { createShipment, NO_TRACKING, shipShipment } from "@/lib/fulfilment/core";
import { shipmentLabels } from "@/lib/fulfilment/label";
import {
  buyLabelSpec,
  completeLabelPurchase,
  labelIdempotencyKey,
  recordLabelPurchase,
  suggestedWeight,
  voidLabelMutation,
  voidLabelSpec,
} from "@/lib/shipping-labels/core";
import { FakeLabelProvider } from "@/lib/shipping-labels/fake";
import { shop } from "@/shop.config";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { newLocation, orderFor, SYSTEM, trackedVariant } from "../inventory/helpers";
import { testDb, uid } from "../support/db";

const h = vi.hoisted(() => ({
  db: null as unknown as StoreDb,
  session: null as AdminSessionView | null,
}));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
vi.mock("@/lib/auth/admin/session", () => ({ getCurrentAdminSession: async () => h.session }));

h.db = testDb();
const db = h.db;
const singleRoute = await import("@/app/admin/(console)/fulfilment/[fulfilmentId]/label/route");
const bulkRoute = await import("@/app/admin/(console)/fulfilment/labels/route");
const fileRoute = await import("@/app/admin/(console)/fulfilment/[fulfilmentId]/carrier-label/route");

const BASE = "http://localhost:3000";
const ADDRESS = {
  name: "Ada Lovelace",
  line1: "12 Harbour Road",
  city: "Cork",
  postalCode: "T12 AB34",
  country: "IE",
  phone: "+353 1 234 5678",
};

function sessionAs(role: AdminRole | string, stage: "active" | "needs_totp" = "active"): AdminSessionView {
  return {
    sessionId: uid(),
    stage,
    enrolled: true,
    admin: { id: uid(), email: "x@example.test", name: "X", role: role as AdminRole },
  } as AdminSessionView;
}

/** A processing order with a delivery address and `shipments` pending shipments, one unit each. */
async function orderWithShipments(shipments = 1, address: typeof ADDRESS | null = ADDRESS) {
  const loc = await newLocation(db, { addressLines: ["Unit 4, Test Park", "Dublin 8"], country: "IE" });
  const v = await trackedVariant(db, { [loc]: 10 });
  const o = await orderFor(db, [{ variantId: v.variantId, quantity: shipments }]);
  await db.update(orders).set({ shippingAddress: address }).where(eq(orders.id, o.orderId));
  const ids: string[] = [];
  for (let i = 0; i < shipments; i += 1) {
    const r = await db.transaction((tx) =>
      createShipment(tx, {
        orderId: o.orderId,
        locationId: loc,
        items: [{ orderLineId: o.lineIds[0]!, quantity: 1 }],
        actor: SYSTEM,
      }),
    );
    ids.push(r.fulfilmentId);
  }
  const [row] = await db.select({ number: orders.number }).from(orders).where(eq(orders.id, o.orderId));
  return { orderId: o.orderId, number: row!.number, fulfilmentIds: ids, variantId: v.variantId, loc };
}

const getLabel = (fulfilmentId: string, query = "") =>
  singleRoute.GET(
    new Request(`${BASE}/admin/fulfilment/${fulfilmentId}/label${query}`, {
      headers: { "x-nonce": "n0nce" },
    }),
    { params: Promise.resolve({ fulfilmentId }) },
  );

const fulfilmentRow = async (id: string) =>
  (await db.select().from(fulfilments).where(eq(fulfilments.id, id)))[0]!;
const labelRows = (fulfilmentId: string) =>
  db.select().from(shippingLabels).where(eq(shippingLabels.fulfilmentId, fulfilmentId));

// ---------- Code 128B ----------

describe("Code 128B encoder", () => {
  it("has a well-formed symbol table", () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    const six = CODE128_PATTERNS.slice(0, 106);
    for (const p of six) {
      expect(p).toMatch(/^[1-4]{6}$/);
      expect([...p].reduce((s, d) => s + Number(d), 0)).toBe(11);
      // Bars (odd positions) always add up to an even number of modules.
      expect((Number(p[0]) + Number(p[2]) + Number(p[4])) % 2).toBe(0);
    }
    expect(new Set(six).size).toBe(106);
    expect(CODE128_PATTERNS[106]).toBe("2331112");
  });

  it("encodes known values with the checksum", () => {
    // Start B, W i k i p e d i a, checksum (104 + 1x55 + 2x73 + ... + 9x65) mod 103 = 88, Stop.
    expect(code128BValues("Wikipedia")).toEqual([104, 55, 73, 75, 73, 80, 69, 68, 73, 65, 88, 106]);
    // "A": Start B 11010010000, A 10100011000, checksum 34 10001011000, Stop 1100011101011.
    expect(code128BModules("A")).toBe(`11010010000${"10100011000"}${"10001011000"}1100011101011`);
    expect(code128BValues("SHOP-100001-2").at(-2)).toBe(
      [..."SHOP-100001-2"].reduce((s, c, i) => s + (c.charCodeAt(0) - 32) * (i + 1), 104) % 103,
    );
  });

  it("draws an SVG and refuses what set B can't write", () => {
    const svg = code128BSvg("AB-1", { label: `<x>` });
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('aria-label="&#60;x&#62;"');
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(isCode128B("é")).toBe(false);
    expect(isCode128B("")).toBe(false);
    expect(() => code128BValues("tab\there")).toThrow();
  });
});

// ---------- Address label routes ----------

describe("address label routes", () => {
  it("refuse without an active session or the permission", async () => {
    const { fulfilmentIds } = await orderWithShipments();
    const id = fulfilmentIds[0]!;
    h.session = null;
    expect((await getLabel(id)).status).toBe(401);
    h.session = sessionAs("owner", "needs_totp");
    expect((await getLabel(id)).status).toBe(401);
    h.session = sessionAs("nobody");
    expect((await getLabel(id)).status).toBe(403);
    expect((await bulkRoute.GET(new Request(`${BASE}/admin/fulfilment/labels?ids=${id}`))).status).toBe(403);
    expect(
      (await fileRoute.GET(new Request(`${BASE}/x`), { params: Promise.resolve({ fulfilmentId: id }) }))
        .status,
    ).toBe(403);
    h.session = sessionAs("support");
    expect((await getLabel(id)).status).toBe(200);
    expect((await getLabel("not-a-uuid")).status).toBe(404);
  });

  it("prints from, to, parcel x of y, reference and barcode, with the nonce and the page size", async () => {
    h.session = sessionAs("staff");
    const { fulfilmentIds, number } = await orderWithShipments(2);
    const res = await getLabel(fulfilmentIds[1]!, "?size=a4");
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const html = await res.text();
    expect(html).toContain('<style nonce="n0nce">');
    expect(html).toContain('<script nonce="n0nce">');
    expect(html).toContain("@page{size:A4;margin:0}");
    expect(html).toContain("Unit 4, Test Park");
    expect(html).toContain(shop.name);
    expect(html).toContain("Ada Lovelace");
    expect(html).toContain("T12 AB34");
    expect(html).toContain("Ireland");
    expect(html).toContain("Tel +353 1 234 5678");
    expect(html).toContain("Parcel 2 of 2");
    expect(html).toContain(`${number}-2`);
    expect(html).toContain("<svg");
    // Default size: 4 x 6 in.
    expect(await (await getLabel(fulfilmentIds[0]!)).text()).toContain("@page{size:4in 6in;margin:0}");
  });

  it("escapes everything from the order", async () => {
    h.session = sessionAs("owner");
    const evil = {
      ...ADDRESS,
      name: `<script>alert("x")</script>`,
      line1: `"><img src=x onerror=alert(1)>`,
      phone: "<b>1</b>",
    };
    const { fulfilmentIds } = await orderWithShipments(1, evil);
    const html = await (await getLabel(fulfilmentIds[0]!)).text();
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>1</b>");
    expect(html).toContain("&#60;script&#62;alert(&#34;x&#34;)&#60;/script&#62;");
    // The only scripts are the page's own, with the nonce.
    expect(html.match(/<script/g)).toHaveLength(1);
  });

  it("prints one label per pending shipment of the orders chosen", async () => {
    h.session = sessionAs("staff");
    const a = await orderWithShipments(2);
    const b = await orderWithShipments(1);
    // A sent shipment isn't printed when asked by order.
    await db.transaction((tx) =>
      shipShipment(tx, { fulfilmentId: a.fulfilmentIds[0]!, tracking: NO_TRACKING, actor: SYSTEM }),
    );
    const res = await bulkRoute.GET(
      new Request(`${BASE}/admin/fulfilment/labels?order=${a.orderId}&order=${b.orderId}&size=a6`),
    );
    const html = await res.text();
    expect(html.match(/class="sheet"/g)).toHaveLength(2);
    expect(html).toContain(`${a.number}-2`);
    expect(html).toContain(`${b.number}-1`);
    expect(html).toContain("@page{size:105mm 148mm;margin:0}");
    const byIds = await bulkRoute.GET(
      new Request(`${BASE}/admin/fulfilment/labels?ids=${a.fulfilmentIds.join(",")},junk`),
    );
    expect((await byIds.text()).match(/class="sheet"/g)).toHaveLength(2);
  });

  it("weighs a shipment from its variants, else uses the default parcel", async () => {
    const { fulfilmentIds, variantId } = await orderWithShipments(1);
    let [l] = await shipmentLabels(db, fulfilmentIds);
    expect(l!.weightGrams).toBeNull();
    expect(suggestedWeight(l!)).toBe(shop.parcel.weightGrams);
    await db.update(productVariants).set({ weightGrams: 350 }).where(eq(productVariants.id, variantId));
    [l] = await shipmentLabels(db, fulfilmentIds);
    expect(l!.weightGrams).toBe(350);
    expect(suggestedWeight(l!)).toBe(350);
  });
});

// ---------- Carrier labels ----------

describe("carrier labels with the fake provider", () => {
  const buyInput = (o: { orderId: string }, fulfilmentId: string, service = "fake_standard") => ({
    orderId: o.orderId,
    fulfilmentId,
    service,
    weightGrams: "800",
  });

  it("buys a label: tracking on the pending shipment, not shipped, audited; voids it", async () => {
    const fake = new FakeLabelProvider();
    const staff = await newAdmin("staff");
    const o = await orderWithShipments(1);
    const fid = o.fulfilmentIds[0]!;

    const intent = await run(staff, buyLabelSpec, recordLabelPurchase(fake), buyInput(o, fid));
    expect(intent.idempotencyKey).toBe(labelIdempotencyKey(intent.labelId));
    expect(intent.shipment.parcels[0]!.weightGrams).toBe(800);
    expect(intent.shipment.to.name).toBe("Ada Lovelace");
    const r = await completeLabelPurchase({ db, provider: fake }, intent);
    expect(r.status).toBe("bought");

    const f = await fulfilmentRow(fid);
    expect(f.status).toBe("pending");
    expect(f.carrier).toBe("Fake Post");
    expect(f.trackingNumber).toMatch(/^FK[0-9A-F]{10}$/);
    expect(f.trackingUrl).toMatch(/^https:\/\//);
    const [row] = await labelRows(fid);
    expect(row).toMatchObject({
      status: "bought",
      provider: "fake",
      service: "fake_standard",
      costMinor: 450,
    });
    expect(row!.labelContentType).toBe("application/pdf");
    expect(new TextDecoder().decode(row!.labelData!.slice(0, 8))).toBe("%PDF-1.4");
    expect(await auditRows("label.buy", fid)).toHaveLength(1);
    expect(await auditRows("label.bought", fid)).toHaveLength(1);

    // The file route serves the stored PDF.
    h.session = sessionAs("support");
    const file = await fileRoute.GET(new Request(`${BASE}/x`), {
      params: Promise.resolve({ fulfilmentId: fid }),
    });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("application/pdf");

    // A second label for the same shipment is refused while this one is live.
    await expect(run(staff, buyLabelSpec, recordLabelPurchase(fake), buyInput(o, fid))).rejects.toThrow(
      UserError,
    );

    await run(staff, voidLabelSpec, voidLabelMutation(fake), {
      orderId: o.orderId,
      fulfilmentId: fid,
      labelId: intent.labelId,
    });
    expect(fake.voided.has(row!.providerLabelId!)).toBe(true);
    expect((await labelRows(fid))[0]!.status).toBe("voided");
    expect(await fulfilmentRow(fid)).toMatchObject({
      carrier: null,
      trackingNumber: null,
      trackingUrl: null,
    });
    expect(await auditRows("label.void", fid)).toHaveLength(1);
  });

  it("refuses to void once the shipment has left", async () => {
    const fake = new FakeLabelProvider();
    const staff = await newAdmin("staff");
    const o = await orderWithShipments(1);
    const fid = o.fulfilmentIds[0]!;
    const intent = await run(
      staff,
      buyLabelSpec,
      recordLabelPurchase(fake),
      buyInput(o, fid, "fake_express"),
    );
    await completeLabelPurchase({ db, provider: fake }, intent);
    const f = await fulfilmentRow(fid);
    await db.transaction((tx) =>
      shipShipment(tx, {
        fulfilmentId: fid,
        tracking: { carrier: f.carrier, trackingNumber: f.trackingNumber, trackingUrl: f.trackingUrl },
        actor: SYSTEM,
      }),
    );
    await expect(
      run(staff, voidLabelSpec, voidLabelMutation(fake), {
        orderId: o.orderId,
        fulfilmentId: fid,
        labelId: intent.labelId,
      }),
    ).rejects.toThrow(/has left/);
    expect(fake.voided.size).toBe(0);
    expect((await labelRows(fid))[0]!.status).toBe("bought");
    expect(await auditRows("label.void", fid)).toHaveLength(0);
    // And no new label for a shipment that has left.
    const o2 = await orderWithShipments(1);
    await db.transaction((tx) =>
      shipShipment(tx, { fulfilmentId: o2.fulfilmentIds[0]!, tracking: NO_TRACKING, actor: SYSTEM }),
    );
    await expect(
      run(staff, buyLabelSpec, recordLabelPurchase(fake), buyInput(o2, o2.fulfilmentIds[0]!)),
    ).rejects.toThrow(/pending shipment/);
  });

  it("an answer lost after buying doesn't buy twice: the retry sends the same key", async () => {
    const fake = new FakeLabelProvider();
    const staff = await newAdmin("staff");
    const o = await orderWithShipments(1);
    const fid = o.fulfilmentIds[0]!;

    fake.failNextBuy("ambiguous_after");
    const first = await run(staff, buyLabelSpec, recordLabelPurchase(fake), buyInput(o, fid));
    expect((await completeLabelPurchase({ db, provider: fake }, first)).status).toBe("uncertain");
    expect(fake.bought.size).toBe(1); // The carrier did make it.
    let [row] = await labelRows(fid);
    expect(row).toMatchObject({ status: "pending", providerLabelId: null });
    expect((await fulfilmentRow(fid)).trackingNumber).toBeNull();

    // Staff press "Buy label" again, even with another service: the recorded attempt is sent again.
    const again = await run(staff, buyLabelSpec, recordLabelPurchase(fake), buyInput(o, fid, "fake_express"));
    expect(again).toMatchObject({
      labelId: first.labelId,
      idempotencyKey: first.idempotencyKey,
      service: "fake_standard",
      retry: true,
    });
    const r = await completeLabelPurchase({ db, provider: fake }, again);
    expect(r.status).toBe("bought");
    expect(fake.bought.size).toBe(1);
    expect(fake.buyCalls).toBe(2);
    [row] = await labelRows(fid);
    expect(row!.status).toBe("bought");
    expect(row!.providerLabelId).toBe(fake.bought.get(first.idempotencyKey)!.providerLabelId);
    expect(await labelRows(fid)).toHaveLength(1);
    expect(await auditRows("label.buy", fid)).toHaveLength(2);
    expect(await auditRows("label.bought", fid)).toHaveLength(1);
  });

  it("a timeout before the carrier acted keeps the row; a refusal removes it so it can be tried again", async () => {
    const fake = new FakeLabelProvider();
    const staff = await newAdmin("staff");
    const o = await orderWithShipments(1);
    const fid = o.fulfilmentIds[0]!;

    fake.failNextBuy("ambiguous_before");
    const a = await run(staff, buyLabelSpec, recordLabelPurchase(fake), buyInput(o, fid));
    expect((await completeLabelPurchase({ db, provider: fake }, a)).status).toBe("uncertain");
    expect(fake.bought.size).toBe(0);
    expect((await labelRows(fid))[0]!.status).toBe("pending");
    // A refusal on the retry: the pending row goes, nothing was bought.
    fake.failNextBuy("refused");
    const b = await run(staff, buyLabelSpec, recordLabelPurchase(fake), buyInput(o, fid));
    expect(b.labelId).toBe(a.labelId);
    expect((await completeLabelPurchase({ db, provider: fake }, b)).status).toBe("failed");
    expect(await labelRows(fid)).toHaveLength(0);
    // A fresh attempt gets a new key and goes through.
    const c = await run(staff, buyLabelSpec, recordLabelPurchase(fake), buyInput(o, fid));
    expect(c.idempotencyKey).not.toBe(a.idempotencyKey);
    expect((await completeLabelPurchase({ db, provider: fake }, c)).status).toBe("bought");
    expect(fake.bought.size).toBe(1);
    const live = await db
      .select()
      .from(shippingLabels)
      .where(and(eq(shippingLabels.fulfilmentId, fid), eq(shippingLabels.status, "bought")));
    expect(live).toHaveLength(1);
  });

  it("validates the form and needs a delivery address", async () => {
    const fake = new FakeLabelProvider();
    const staff = await newAdmin("staff");
    const o = await orderWithShipments(1);
    const fid = o.fulfilmentIds[0]!;
    await expect(
      run(staff, buyLabelSpec, recordLabelPurchase(fake), { ...buyInput(o, fid), weightGrams: "0" }),
    ).rejects.toThrow();
    await expect(
      run(staff, buyLabelSpec, recordLabelPurchase(fake), { ...buyInput(o, fid), service: "<x>" }),
    ).rejects.toThrow();
    const noAddress = await orderWithShipments(1, null);
    await expect(
      run(staff, buyLabelSpec, recordLabelPurchase(fake), buyInput(noAddress, noAddress.fulfilmentIds[0]!)),
    ).rejects.toThrow(/no delivery address/);
    expect(await labelRows(noAddress.fulfilmentIds[0]!)).toHaveLength(0);
  });
});
