// The storefront picker's pure helpers: keeping the URL in step with the picked variant, and the colour
// swatches on product cards. No database: products are built in memory.
import { describe, expect, it } from "vitest";
import { cardSwatches } from "@/components/catalog/card-swatches";
import { variantSearch } from "@/components/catalog/variant-url";
import type { EffectivePrice } from "@/lib/catalog/pricing";
import {
  comboKey,
  resolveVariant,
  type ShopOption,
  type ShopProduct,
  type ShopVariant,
} from "@/lib/catalog/variant-select";

const price = (amountMinor: number) => ({ amountMinor, onSale: false }) as unknown as EffectivePrice;

function variant(id: string, valueIds: string[], o: Partial<ShopVariant> = {}): ShopVariant {
  return {
    id,
    sku: id.toUpperCase(),
    title: "",
    label: "",
    optionValueIds: valueIds,
    options: [],
    priceMinor: 2000,
    price: price(2000),
    inStock: true,
    available: true,
    stockToShow: null,
    barcode: null,
    photoIndex: null,
    ...o,
  };
}

const size: ShopOption = {
  id: "size",
  name: "Size",
  kind: "buttons",
  param: "size",
  values: ["S", "M", "L"].map((l) => ({ id: l.toLowerCase(), label: l, swatch: null, photoIndex: null })),
};
const colour = (values: string[], photoOf: Record<string, number> = {}): ShopOption => ({
  id: "colour",
  name: "Colour",
  kind: "swatch",
  param: "colour",
  values: values.map((label) => ({
    id: label.toLowerCase().replace(/ /g, "-"),
    label,
    swatch: { color: "#000000", image: null },
    photoIndex: photoOf[label] ?? null,
  })),
});

function product(options: ShopOption[], variants: ShopVariant[], defaultVariantId?: string) {
  const matrix: ShopProduct["matrix"] = {};
  for (const v of variants) matrix[comboKey(v.optionValueIds)] = { variantId: v.id, available: v.available };
  return { options, variants, matrix, defaultVariantId: defaultVariantId ?? variants[0]?.id ?? null };
}

// The seeded T-shirt's shape: no small navy, large navy sold out, the navy photo on its variants.
const tee = product(
  [size, colour(["Natural", "Navy"])],
  [
    variant("s-nat", ["s", "natural"], { photoIndex: 0 }),
    variant("m-nat", ["m", "natural"], { photoIndex: 0 }),
    variant("l-nat", ["l", "natural"], { photoIndex: 0 }),
    variant("m-navy", ["m", "navy"], { photoIndex: 1 }),
    variant("l-navy", ["l", "navy"], { photoIndex: 1, inStock: false, available: false }),
  ],
);
const byId = (id: string) => tee.variants.find((v) => v.id === id)!;

describe("variantSearch", () => {
  it("writes readable option parameters", () => {
    expect(variantSearch("", tee, byId("m-navy"))).toBe("?size=m&colour=navy");
  });

  it("replaces an earlier choice and ?variant=, keeping other parameters", () => {
    expect(variantSearch("?utm_source=mail&variant=x&size=s&Colour=Natural", tee, byId("l-navy"))).toBe(
      "?utm_source=mail&size=l&colour=navy",
    );
  });

  it("says nothing for a product without options", () => {
    const one = product([], [variant("only", [])]);
    expect(variantSearch("", one, one.variants[0]!)).toBe("");
    expect(variantSearch("?ref=x", one, one.variants[0]!)).toBe("?ref=x");
  });

  it("round-trips through resolveVariant, so a reload opens on the same variant", () => {
    for (const v of tee.variants) {
      const search = variantSearch("?utm_campaign=x", tee, v);
      expect(resolveVariant(tee, new URLSearchParams(search))?.id).toBe(v.id);
    }
  });
});

describe("values whose URL form would be lost or shared", () => {
  /** An option whose value ids are v0, v1, ... in label order, one variant per value. */
  function oneOption(kind: ShopOption["kind"], labels: string[]) {
    const option: ShopOption = {
      id: "o",
      name: "Size",
      kind,
      param: "size",
      values: labels.map((label, i) => ({
        id: `v${i}`,
        label,
        swatch: kind === "swatch" ? { color: "#000000", image: null } : null,
        photoIndex: null,
      })),
    };
    return product(
      [option],
      labels.map((_, i) => variant(`var${i}`, [`v${i}`])),
    );
  }
  const cases: [string, string[]][] = [
    ["non-Latin labels (no slug at all)", ["小", "大"]],
    ["labels with the same slug", ["S", "S+"]],
    ["fractions", ["1/2", "1-2"]],
  ];

  for (const [what, labels] of cases) {
    it(`opens the right variant for ${what}`, () => {
      const p = oneOption("buttons", labels);
      const params = p.variants.map((v) => variantSearch("", p, v));
      expect(new Set(params).size).toBe(labels.length);
      for (const [i, v] of p.variants.entries()) {
        expect(resolveVariant(p, new URLSearchParams(params[i]!))?.id).toBe(v.id);
      }
    });

    it(`gives card swatches links of their own for ${what}`, () => {
      const p = oneOption("swatch", labels);
      const items = cardSwatches(p)!.items;
      expect(new Set(items.map((i) => i.query)).size).toBe(labels.length);
      for (const [i, item] of items.entries()) {
        expect(resolveVariant(p, new URLSearchParams(item.query))?.id).toBe(`var${i}`);
      }
    });
  }

  it("writes the label when the slug is lost or shared, and the slug otherwise", () => {
    const p = oneOption("buttons", ["小", "S", "S+", "Forest green"]);
    expect(p.variants.map((v) => variantSearch("", p, v))).toEqual([
      `?size=${encodeURIComponent("小")}`,
      "?size=S",
      "?size=S%2B",
      "?size=forest-green",
    ]);
    // Typed by hand: the exact label first, then ignoring case or the slug when only one value fits.
    expect(resolveVariant(p, new URLSearchParams("size=S%2B"))?.id).toBe("var2");
    expect(resolveVariant(p, new URLSearchParams("size=s"))?.id).toBe("var1");
    expect(resolveVariant(p, new URLSearchParams("size=Forest%20Green"))?.id).toBe("var3");
    expect(resolveVariant(p, new URLSearchParams("size=%E4%B8%AD"))).toBeNull();
  });
});

describe("cardSwatches", () => {
  it("lists the swatch option's values with links and the photo to show", () => {
    const s = cardSwatches(tee);
    expect(s?.option.name).toBe("Colour");
    expect(s?.items.map((i) => [i.label, i.query, i.photoIndex, i.soldOut])).toEqual([
      ["Natural", "colour=natural", 0, false],
      ["Navy", "colour=navy", 1, false],
    ]);
    expect(s?.more).toBe(0);
  });

  it("a value's own photo wins over its variants'", () => {
    const p = product(
      [colour(["Red", "Blue"], { Blue: 3 })],
      [variant("r", ["red"], { photoIndex: 2 }), variant("b", ["blue"], { photoIndex: 2 })],
    );
    expect(cardSwatches(p)?.items.map((i) => i.photoIndex)).toEqual([2, 3]);
  });

  it("shows five and counts the rest", () => {
    const names = ["Red", "Blue", "Green", "Black", "White", "Pink", "Forest green", "Sand"];
    const p = product(
      [colour(names)],
      names.map((n) => variant(n, [n.toLowerCase().replace(/ /g, "-")])),
    );
    const s = cardSwatches(p);
    expect(s?.items).toHaveLength(5);
    expect(s?.more).toBe(3);
    expect(cardSwatches(p, 8)?.items.at(-2)?.query).toBe("colour=forest-green");
  });

  it("marks a colour sold out only when none of its variants can be bought", () => {
    const p = product(
      [size, colour(["Natural", "Navy"])],
      [
        variant("s-nat", ["s", "natural"]),
        variant("l-navy", ["l", "navy"], { inStock: false, available: false }),
      ],
    );
    expect(cardSwatches(p)?.items.map((i) => i.soldOut)).toEqual([false, true]);
  });

  it("has nothing for a product without a swatch option, or with a single colour", () => {
    expect(cardSwatches(product([size], [variant("s", ["s"]), variant("m", ["m"])]))).toBeNull();
    expect(cardSwatches(product([colour(["Navy"])], [variant("n", ["navy"])]))).toBeNull();
    expect(cardSwatches(product([], [variant("only", [])]))).toBeNull();
  });
});
