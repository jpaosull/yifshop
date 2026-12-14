// Fixtures for the discoverability tests: a live product with everything a search engine or AI tool reads
// (description, photo, details, questions, food information, a barcode), priced in every market.
import { and, eq } from "drizzle-orm";
import { prices, products, productVariants, type StoreDb } from "@/db";
import { makeProduct, type TestProduct } from "../checkout/helpers";
import { uid } from "../support/db";

/** A valid EAN-13 no other test has used (barcodes are unique). */
export function makeGtin(): string {
  const body = Array.from({ length: 12 }, () => Math.floor(Math.random() * 10)).join("");
  const sum = body
    .split("")
    .map(Number)
    .reverse()
    .reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}

export type RichProduct = TestProduct & { title: string; gtin: string };

export async function richProduct(
  db: StoreDb,
  opts: {
    title?: string;
    restricted?: "alcohol" | null;
    medicine?: "general_sale" | null;
    availability?: "available" | "preorder" | "coming_soon";
    expected?: string | null;
    returnRule?: "standard" | "perishable";
    photos?: { src: string; alt: string }[];
    description?: string;
  } = {},
): Promise<RichProduct> {
  const t = await makeProduct(db, {
    fields: [],
    availability: opts.availability,
    expected: opts.expected ?? null,
  });
  const title = opts.title ?? `Enamel jug ${uid()}`;
  await db
    .update(products)
    .set({
      title,
      summary: "A jug for the table.",
      description:
        opts.description ??
        "Steel coated in white enamel, with a pouring lip.\n\nHolds a litre. Fine in the dishwasher.",
      photos: opts.photos ?? [
        { src: "/products/jug.jpg", alt: "A white enamel jug" },
        { src: "https://cdn.example.test/jug-side.jpg", alt: "" },
      ],
      attributes: [
        { label: "Material", value: "Enamelled steel" },
        { label: "Capacity", value: "1", unit: "l" },
      ],
      faqs: [{ question: "Can it go on a hob?", answer: "Yes, on gas or electric." }],
      food: {
        ingredients: "Oats, milk",
        contains: ["milk"],
        mayContain: ["tree_nuts"],
        storage: "Keep dry",
        shelfLife: "Six months",
      },
      returnRule: opts.returnRule ?? "standard",
      restricted: opts.restricted ?? null,
      medicine: opts.medicine ?? null,
    })
    .where(eq(products.id, t.productId));
  const gtin = makeGtin();
  await db.update(productVariants).set({ barcode: gtin }).where(eq(productVariants.id, t.variantId));
  return { ...t, title, gtin };
}

/** Put a variant on sale in a market (no history: in IE and the EU it then isn't shown as a sale). */
export async function putOnSale(
  db: StoreDb,
  variantId: string,
  country: string,
  saleMinor: number,
  window: { startsAt: Date; endsAt: Date },
) {
  await db
    .update(prices)
    .set({ saleAmountMinor: saleMinor, saleStartsAt: window.startsAt, saleEndsAt: window.endsAt })
    .where(and(eq(prices.variantId, variantId), eq(prices.country, country)));
}

/**
 * A small XML well-formedness check: every tag closes in order, every & starts an entity, and nothing but
 * text sits between tags. Enough to catch unescaped product text in a feed.
 */
export function wellFormedXml(xml: string): string | null {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, "");
  const stack: string[] = [];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|([^<]+)|(<)/g;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (m[6]) return `stray < at ${m.index}`;
    if (m[5] !== undefined) {
      const bad = /&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i.exec(m[5]);
      if (bad) return `stray & in "${m[5].slice(0, 40)}"`;
      continue;
    }
    const [, close, name, , self] = m;
    if (self) continue;
    if (close) {
      if (stack.pop() !== name) return `</${name}> closes the wrong element`;
    } else stack.push(name!);
  }
  return stack.length === 0 ? null : `unclosed <${stack.at(-1)}>`;
}
