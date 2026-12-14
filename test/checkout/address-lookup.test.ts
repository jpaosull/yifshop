// Address lookup at checkout (src/lib/address-lookup): Google's address components mapped per country from
// recorded Google-shaped responses, the Google adapter's requests (through a fake fetch: Google is never
// called), the limits (per cart, per IP, the daily cap), timeouts falling back, the provider switch, the
// launch check, and the routes refusing when the lookup is off.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAddressLookupProvider } from "@/lib/address-lookup/fake";
import { GoogleAddressLookupProvider } from "@/lib/address-lookup/google";
import { type GoogleAddressComponent, mapGoogleAddress } from "@/lib/address-lookup/google-map";
import { addressLookupLaunchFindings } from "@/lib/address-lookup/launch";
import {
  addressDetails,
  type LookupContext,
  lookupRegions,
  suggestAddresses,
} from "@/lib/address-lookup/lookup";
import { createCart } from "@/lib/cart/cart";
import type { StoreDb } from "@/lib/db";
import { MARKETS } from "@/lib/markets";
import { RATE_LIMITS } from "@/lib/security/rate-limit";
import { testDb, uid } from "../support/db";

const h = vi.hoisted(() => ({ db: null as unknown as StoreDb, token: null as string | null }));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
vi.mock("@/lib/cart/session", async () => {
  const { findCart } = await import("@/lib/cart/cart");
  return {
    currentCart: (db: StoreDb, market: { key: "IE" | "GB" | "US" | "EU" }) =>
      findCart(db, market.key, { token: h.token, customerId: null }),
  };
});

h.db = testDb();
const db = h.db;
const autocompleteRoute = await import("@/app/api/address/autocomplete/route");
const detailsRoute = await import("@/app/api/address/details/route");
const { getAddressLookupProvider } = await import("@/lib/address-lookup/registry");

const c = (longText: string, types: string[], shortText = longText): GoogleAddressComponent => ({
  longText,
  shortText,
  types,
});

/** A day nobody else's test uses, so the shop-wide daily bucket starts empty. */
const freshDay = () =>
  new Date(Date.UTC(2200 + Math.floor(Math.random() * 7000), 0, 1 + Math.floor(Math.random() * 28)));
const freshIp = () =>
  `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const session = () => crypto.randomUUID();

function ctx(over: Partial<LookupContext> = {}): LookupContext & { provider: FakeAddressLookupProvider } {
  return {
    db,
    provider: new FakeAddressLookupProvider(),
    market: MARKETS.ie,
    visitor: `v_${uid()}`,
    ip: freshIp(),
    dailyLimit: 10_000,
    now: freshDay(),
    ...over,
  } as LookupContext & { provider: FakeAddressLookupProvider };
}

describe("Google address components to the shop's fields", () => {
  it("Ireland: Eircode as the postcode and the county as the region", () => {
    // Recorded shape of places/{id}?fields=addressComponents for a Dublin street address.
    const a = mapGoogleAddress([
      c("12", ["street_number"]),
      c("Main Street", ["route"], "Main St"),
      c("Dublin 2", ["postal_town"]),
      c("Dublin", ["locality", "political"]),
      c("County Dublin", ["administrative_area_level_1", "political"], "D"),
      c("Ireland", ["country", "political"], "IE"),
      c("D02 x285", ["postal_code"]),
    ]);
    expect(a).toEqual({
      line1: "12 Main Street",
      line2: "",
      city: "Dublin",
      region: "County Dublin",
      postalCode: "D02 X285",
      country: "IE",
    });
  });

  it("Ireland: a house with a name and no street is the first line", () => {
    const a = mapGoogleAddress([
      c("Rose Cottage", ["premise"]),
      c("Kinsale", ["locality", "political"]),
      c("County Cork", ["administrative_area_level_2", "political"], "CO"),
      c("Ireland", ["country", "political"], "IE"),
      c("P17 Y276", ["postal_code"]),
    ]);
    expect(a).toMatchObject({
      line1: "Rose Cottage",
      city: "Kinsale",
      region: "County Cork",
      postalCode: "P17 Y276",
    });
  });

  it("UK: the post town and postcode, a flat on the second line, no county", () => {
    const a = mapGoogleAddress([
      c("2", ["subpremise"]),
      c("10", ["street_number"]),
      c("High Street", ["route"], "High St"),
      c("Islington", ["locality", "political"]),
      c("London", ["postal_town"]),
      c("Greater London", ["administrative_area_level_2", "political"]),
      c("England", ["administrative_area_level_1", "political"], "England"),
      c("United Kingdom", ["country", "political"], "GB"),
      c("N1 9GU", ["postal_code"]),
    ]);
    expect(a).toEqual({
      line1: "10 High Street",
      line2: "Flat 2",
      city: "London",
      region: "",
      postalCode: "N1 9GU",
      country: "GB",
    });
  });

  it("US: the state code and the five-digit ZIP", () => {
    const a = mapGoogleAddress([
      c("4", ["subpremise"]),
      c("1600", ["street_number"]),
      c("Amphitheatre Parkway", ["route"], "Amphitheatre Pkwy"),
      c("Mountain View", ["locality", "political"]),
      c("Santa Clara County", ["administrative_area_level_2", "political"]),
      c("California", ["administrative_area_level_1", "political"], "CA"),
      c("United States", ["country", "political"], "US"),
      c("94043", ["postal_code"]),
      c("1351", ["postal_code_suffix"]),
    ]);
    expect(a).toEqual({
      line1: "1600 Amphitheatre Parkway",
      line2: "#4",
      city: "Mountain View",
      region: "CA",
      postalCode: "94043",
      country: "US",
    });
  });

  it("EU: street before number in Germany, number first in France, the province in Italy", () => {
    const de = mapGoogleAddress([
      c("12", ["street_number"]),
      c("Hauptstraße", ["route"]),
      c("Berlin", ["locality", "political"]),
      c("Berlin", ["administrative_area_level_1", "political"], "BE"),
      c("Germany", ["country", "political"], "DE"),
      c("10115", ["postal_code"]),
    ]);
    expect(de).toMatchObject({
      line1: "Hauptstraße 12",
      city: "Berlin",
      region: "",
      postalCode: "10115",
      country: "DE",
    });
    const fr = mapGoogleAddress([
      c("10", ["street_number"]),
      c("Rue de Rivoli", ["route"]),
      c("Paris", ["locality", "political"]),
      c("Île-de-France", ["administrative_area_level_1", "political"], "IDF"),
      c("France", ["country", "political"], "FR"),
      c("75001", ["postal_code"]),
    ]);
    expect(fr).toMatchObject({ line1: "10 Rue de Rivoli", city: "Paris", region: "", country: "FR" });
    const it_ = mapGoogleAddress([
      c("5", ["street_number"]),
      c("Via Roma", ["route"]),
      c("Milano", ["locality", "political"]),
      c("Città Metropolitana di Milano", ["administrative_area_level_2", "political"], "MI"),
      c("Lombardia", ["administrative_area_level_1", "political"], "Lombardia"),
      c("Italy", ["country", "political"], "IT"),
      c("20121", ["postal_code"]),
    ]);
    expect(it_).toMatchObject({ line1: "Via Roma 5", city: "Milano", region: "MI", country: "IT" });
  });

  it("returns null without a country or anything for the first line", () => {
    expect(mapGoogleAddress([c("12", ["street_number"]), c("Main Street", ["route"])])).toBeNull();
    expect(mapGoogleAddress([c("Ireland", ["country"], "IE"), c("Dublin", ["locality"])])).toBeNull();
  });
});

describe("the Google adapter's requests (fake fetch)", () => {
  function fakeFetch(answer: unknown, status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(answer), {
        status,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    return { impl, calls };
  }

  it("asks autocomplete for street addresses in the market's countries, with the key in a header", async () => {
    const f = fakeFetch({
      suggestions: [
        {
          placePrediction: {
            placeId: "ChIJabc123",
            text: { text: "12 Main Street, Dublin 2, Ireland" },
            structuredFormat: {
              mainText: { text: "12 Main Street" },
              secondaryText: { text: "Dublin 2, Ireland" },
            },
          },
        },
        { queryPrediction: { text: { text: "main street" } } },
      ],
    });
    const g = new GoogleAddressLookupProvider("test-key", f.impl);
    const token = session();
    const out = await g.suggest({
      input: "12 main",
      sessionToken: token,
      regionCodes: ["IE"],
      language: "en-IE",
      signal: new AbortController().signal,
    });
    expect(out).toEqual([{ id: "ChIJabc123", main: "12 Main Street", secondary: "Dublin 2, Ireland" }]);
    const call = f.calls[0]!;
    expect(call.url).toBe("https://places.googleapis.com/v1/places:autocomplete");
    const headers = new Headers(call.init.headers);
    expect(headers.get("x-goog-api-key")).toBe("test-key");
    expect(call.url).not.toContain("test-key");
    const body = JSON.parse(String(call.init.body));
    expect(body).toMatchObject({
      input: "12 main",
      sessionToken: token,
      languageCode: "en-IE",
      includedRegionCodes: ["ie"],
    });
  });

  it("leaves the region filter out when there are more than Google's 15 countries", async () => {
    const f = fakeFetch({ suggestions: [] });
    await new GoogleAddressLookupProvider("k", f.impl).suggest({
      input: "hauptstr",
      sessionToken: session(),
      regionCodes: MARKETS.eu.shipTo,
      language: "en-IE",
      signal: new AbortController().signal,
    });
    expect(JSON.parse(String(f.calls[0]!.init.body)).includedRegionCodes).toBeUndefined();
  });

  it("asks details for address components only, in the same session, and maps them", async () => {
    const f = fakeFetch({
      addressComponents: [
        c("12", ["street_number"]),
        c("Main Street", ["route"]),
        c("Dublin", ["locality"]),
        c("County Dublin", ["administrative_area_level_1"]),
        c("Ireland", ["country"], "IE"),
        c("D02 X285", ["postal_code"]),
      ],
    });
    const token = session();
    const a = await new GoogleAddressLookupProvider("k", f.impl).details({
      id: "ChIJabc123",
      sessionToken: token,
      language: "en-IE",
      signal: new AbortController().signal,
    });
    expect(a).toMatchObject({ line1: "12 Main Street", postalCode: "D02 X285", country: "IE" });
    const url = new URL(f.calls[0]!.url);
    expect(url.pathname).toBe("/v1/places/ChIJabc123");
    expect(url.searchParams.get("sessionToken")).toBe(token);
    expect(new Headers(f.calls[0]!.init.headers).get("x-goog-fieldmask")).toBe("addressComponents");
  });

  it("throws with the status only when Google refuses (its text may repeat the address)", async () => {
    const f = fakeFetch({ error: { message: "Bad input: 12 Main Street" } }, 400);
    const err = await new GoogleAddressLookupProvider("k", f.impl)
      .suggest({
        input: "12 Main Street",
        sessionToken: session(),
        regionCodes: ["IE"],
        language: "en",
        signal: new AbortController().signal,
      })
      .catch((e: Error) => e);
    expect(String(err)).toContain("400");
    expect(String(err)).not.toContain("Main Street");
  });
});

describe("lookups and their limits", () => {
  it("is off without a provider", async () => {
    expect(
      await suggestAddresses(ctx({ provider: null }), { input: "12 main", sessionToken: session() }),
    ).toEqual({
      ok: false,
      reason: "off",
    });
    expect(
      await addressDetails(ctx({ provider: null }), { id: "fake-ie-1", sessionToken: session() }),
    ).toEqual({
      ok: false,
      reason: "off",
    });
  });

  it("asks nothing under three characters", async () => {
    const x = ctx();
    expect(await suggestAddresses(x, { input: " 1 ", sessionToken: session() })).toEqual({
      ok: true,
      value: [],
    });
    expect(x.provider.calls).toHaveLength(0);
  });

  it("finds and fills an address in the market, with one session token throughout", async () => {
    const x = ctx();
    const token = session();
    const s = await suggestAddresses(x, { input: "main", sessionToken: token });
    expect(s.ok && s.value.map((v) => v.id)).toEqual(["fake-ie-1"]);
    const d = await addressDetails(x, { id: "fake-ie-1", sessionToken: token });
    expect(d).toMatchObject({ ok: true, value: { line1: "12 Main Street", postalCode: "D02 X285" } });
    expect(x.provider.calls.map((call) => call.sessionToken)).toEqual([token, token]);
    expect(x.provider.calls[0]!.regionCodes).toEqual(["IE"]);
  });

  it("searches only the country picked on the form, if the market delivers there", () => {
    expect(lookupRegions(MARKETS.eu, "DE")).toEqual(["DE"]);
    expect(lookupRegions(MARKETS.eu, "GB")).toEqual(MARKETS.eu.shipTo);
    expect(lookupRegions(MARKETS.eu, "")).toEqual(MARKETS.eu.shipTo);
  });

  it("refuses an address outside the market", async () => {
    expect(await addressDetails(ctx(), { id: "fake-gb-1", sessionToken: session() })).toEqual({
      ok: false,
      reason: "outside",
    });
  });

  it("limits each cart", async () => {
    const x = ctx();
    const { limit } = RATE_LIMITS.addressLookupPerVisitor;
    for (let i = 0; i < limit; i++) {
      expect(
        (await suggestAddresses({ ...x, ip: freshIp() }, { input: "main", sessionToken: session() })).ok,
      ).toBe(true);
    }
    const over = await suggestAddresses({ ...x, ip: freshIp() }, { input: "main", sessionToken: session() });
    expect(over).toEqual({ ok: false, reason: "limited" });
    // Another cart is unaffected.
    expect(
      (await suggestAddresses({ ...x, visitor: `v_${uid()}` }, { input: "main", sessionToken: session() }))
        .ok,
    ).toBe(true);
  });

  it("limits each IP across carts", async () => {
    const ip = freshIp();
    const { limit } = RATE_LIMITS.addressLookupPerIp;
    const day = freshDay();
    for (let i = 0; i < limit; i++) {
      await suggestAddresses(ctx({ ip, now: day }), { input: "main", sessionToken: session() });
    }
    const over = await suggestAddresses(ctx({ ip, now: day }), { input: "main", sessionToken: session() });
    expect(over).toEqual({ ok: false, reason: "limited" });
  });

  it("stops for the whole shop at the daily cap, and starts again the next day", async () => {
    const day = freshDay();
    const x = ctx({ dailyLimit: 2, now: day });
    expect(
      (await suggestAddresses({ ...x, visitor: `v_${uid()}` }, { input: "main", sessionToken: session() }))
        .ok,
    ).toBe(true);
    expect(
      (await addressDetails({ ...x, visitor: `v_${uid()}` }, { id: "fake-ie-1", sessionToken: session() }))
        .ok,
    ).toBe(true);
    const over = await suggestAddresses(
      { ...x, visitor: `v_${uid()}` },
      { input: "main", sessionToken: session() },
    );
    expect(over).toEqual({ ok: false, reason: "limited" });
    expect(x.provider.calls).toHaveLength(2);
    const nextDay = new Date(day.getTime() + 86_400_000);
    expect(
      (
        await suggestAddresses(
          { ...x, now: nextDay, visitor: `v_${uid()}` },
          { input: "main", sessionToken: session() },
        )
      ).ok,
    ).toBe(true);
    expect(
      (await suggestAddresses(ctx({ dailyLimit: 0 }), { input: "main", sessionToken: session() })).ok,
    ).toBe(false);
  });

  it("falls back to typing it in when the provider is slow or fails", async () => {
    const slow = ctx({ timeoutMs: 50 });
    slow.provider.delayMs = 5_000;
    const started = Date.now();
    expect(await suggestAddresses(slow, { input: "main", sessionToken: session() })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await addressDetails(slow, { id: "fake-ie-1", sessionToken: session() })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(Date.now() - started).toBeLessThan(2_000);

    const failing = ctx();
    failing.provider.fail = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await suggestAddresses(failing, { input: "12 Main Street", sessionToken: session() })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    // What the customer typed never reaches the log.
    expect(log.mock.calls.flat().join(" ")).not.toContain("Main Street");
    log.mockRestore();
  });
});

describe("the provider switch", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is off by default, google when the key is set, fake only outside production", () => {
    vi.stubEnv("ADDRESS_LOOKUP_PROVIDER", "");
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "");
    expect(getAddressLookupProvider()).toBeNull();

    vi.stubEnv("GOOGLE_PLACES_API_KEY", "test-places-key");
    expect(getAddressLookupProvider()?.name).toBe("google");

    vi.stubEnv("ADDRESS_LOOKUP_PROVIDER", "none");
    expect(getAddressLookupProvider()).toBeNull();

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("ADDRESS_LOOKUP_PROVIDER", "google");
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "");
    expect(getAddressLookupProvider()).toBeNull();

    vi.stubEnv("ADDRESS_LOOKUP_PROVIDER", "fake");
    expect(getAddressLookupProvider()?.name).toBe("fake");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "");
    expect(getAddressLookupProvider()).toBeNull();
    log.mockRestore();
  });

  it("launch:check warns when it is on with no key, fails on fake", () => {
    expect(addressLookupLaunchFindings({ provider: "none", hasGoogleKey: false, dailyLimit: 2000 })).toEqual(
      [],
    );
    expect(addressLookupLaunchFindings({ provider: "google", hasGoogleKey: true, dailyLimit: 2000 })).toEqual(
      [],
    );
    expect(
      addressLookupLaunchFindings({ provider: "google", hasGoogleKey: false, dailyLimit: 2000 })[0]?.level,
    ).toBe("warn");
    expect(
      addressLookupLaunchFindings({ provider: "fake", hasGoogleKey: false, dailyLimit: 2000 })[0]?.level,
    ).toBe("fail");
  });
});

describe("the /api/address routes", () => {
  const BASE = "http://localhost:3000";
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${BASE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": freshIp(), ...headers },
      body: JSON.stringify(body),
    });

  beforeEach(async () => {
    const { token } = await createCart(db, { country: "IE", currency: "EUR", customerId: null });
    h.token = token;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuse every request while the lookup is off", async () => {
    vi.stubEnv("ADDRESS_LOOKUP_PROVIDER", "none");
    const a = await autocompleteRoute.POST(
      post("/api/address/autocomplete", { market: "ie", input: "main", sessionToken: session() }),
    );
    expect(a.status).toBe(404);
    const d = await detailsRoute.POST(
      post("/api/address/details", { market: "ie", id: "fake-ie-1", sessionToken: session() }),
    );
    expect(d.status).toBe(404);
  });

  it("answer a same-origin visitor with a cart, and refuse others", async () => {
    vi.stubEnv("ADDRESS_LOOKUP_PROVIDER", "fake");
    const token = session();
    const ok = await autocompleteRoute.POST(
      post("/api/address/autocomplete", { market: "ie", input: "main", sessionToken: token }),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect((await ok.json()).suggestions[0].id).toBe("fake-ie-1");
    const d = await detailsRoute.POST(
      post("/api/address/details", { market: "ie", id: "fake-ie-1", sessionToken: token }),
    );
    expect((await d.json()).address).toMatchObject({ line1: "12 Main Street", country: "IE" });

    const other = await autocompleteRoute.POST(
      post(
        "/api/address/autocomplete",
        { market: "ie", input: "main", sessionToken: session() },
        { origin: "https://evil.example" },
      ),
    );
    expect(other.status).toBe(403);

    const bad = await autocompleteRoute.POST(
      post("/api/address/autocomplete", { market: "ie", input: "main", sessionToken: "x" }),
    );
    expect(bad.status).toBe(400);

    h.token = null;
    const noCart = await autocompleteRoute.POST(
      post("/api/address/autocomplete", { market: "ie", input: "main", sessionToken: session() }),
    );
    expect(noCart.status).toBe(403);
  });
});
