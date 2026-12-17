// The "Search and AI" checklist in the admin (/admin/discoverability) and the MCP tool `discoverability_report`:
// what would help search engines and AI assistants describe the shop's products well, counted from live data.
// Each check says how many of how many are done (a percentage, never a made-up score) and links to the
// products that need something. Read-only.
import { and, eq, inArray } from "drizzle-orm";
import { mediaAssets, products, productVariants, type StoreExecutor } from "@/db";
import { listCategoryTemplates } from "@/lib/catalog/knowledge-admin";
import { variantSellable } from "@/lib/catalog/sellable";
import { selectInBatches } from "@/lib/db/batches";
import { MARKET_CODES, MARKETS } from "@/lib/markets";
import { shop } from "@/shop.config";
import { AI_CRAWLER_LABELS, discoverability, SHOPPING_MCP_PATH } from "./config";
import { loadGoogleFeed } from "./feeds";
import { googleFeedProblems, validGtin } from "./google-feed";
import { indexNowStatus } from "./indexnow";

/** Photos smaller than this on their shorter side are flagged: Google recommends 800 by 800 or more. */
export const MIN_PHOTO_PX = 800;
/** Products listed under a check, at most. */
const EXAMPLES = 8;

export type ReadinessItem = { label: string; href: string };

export type ReadinessCheck = {
  key: string;
  title: string;
  /** "ok": all done. "todo": something to fix. "info": a setting or fact, nothing to fix. */
  status: "ok" | "todo" | "info";
  /** Done of total, when it counts things. */
  done?: number;
  total?: number;
  detail: string;
  /** Some of what needs fixing, each with a link to fix it. */
  items?: ReadinessItem[];
  /** How many more need fixing than `items` lists. */
  more?: number;
  fix?: ReadinessItem;
};

export type ReadinessReport = { checks: ReadinessCheck[]; liveProducts: number };

/** "12 of 16 (75%)". */
export function percentText(done: number, total: number): string {
  if (total === 0) return "nothing to check";
  return `${done} of ${total} (${Math.floor((done / total) * 100)}%)`;
}

const productHref = (id: string, section?: string) => `/admin/catalogue/${id}${section ? `#${section}` : ""}`;

function counted(
  key: string,
  title: string,
  done: number,
  total: number,
  missing: { id: string; title: string }[],
  what: string,
  section?: string,
): ReadinessCheck {
  return {
    key,
    title,
    status: total === 0 || done === total ? "ok" : "todo",
    done,
    total,
    detail: total === 0 ? "Nothing to check yet." : `${percentText(done, total)} ${what}.`,
    items: missing.slice(0, EXAMPLES).map((p) => ({ label: p.title, href: productHref(p.id, section) })),
    more: Math.max(0, missing.length - EXAMPLES),
  };
}

export async function readinessReport(
  db: StoreExecutor,
  opts: { origin: string; slugs?: readonly string[] },
): Promise<ReadinessReport> {
  const settings = discoverability();
  const rows = await db
    .select({
      id: products.id,
      title: products.title,
      description: products.description,
      photos: products.photos,
      category: products.category,
      attributes: products.attributes,
      food: products.food,
      returnRule: products.returnRule,
    })
    .from(products)
    .where(
      and(eq(products.status, "live"), opts.slugs ? inArray(products.slug, [...opts.slugs]) : undefined),
    );
  const ids = rows.map((r) => r.id);
  const checks: ReadinessCheck[] = [];

  // Descriptions.
  const noDescription = rows.filter((r) => r.description.trim().length < 50);
  checks.push(
    counted(
      "descriptions",
      "Product descriptions",
      rows.length - noDescription.length,
      rows.length,
      noDescription,
      "live products have a description of at least a sentence or two",
      "description",
    ),
  );

  // Photos and their alt text.
  const noPhoto = rows.filter((r) => r.photos.length === 0);
  checks.push(
    counted(
      "photos",
      "Product photos",
      rows.length - noPhoto.length,
      rows.length,
      noPhoto,
      "have a photo (the Google feed needs one)",
    ),
  );
  const photos = rows.flatMap((r) => r.photos.map((ph) => ({ product: r, ph })));
  const noAlt = photos.filter((x) => !x.ph.alt?.trim());
  checks.push(
    counted(
      "alt",
      "Photo descriptions (alt text)",
      photos.length - noAlt.length,
      photos.length,
      [...new Map(noAlt.map((x) => [x.product.id, x.product])).values()],
      "photos describe what they show",
    ),
  );

  // Photo sizes, for photos uploaded through the admin (their size is known).
  const srcs = [...new Set(photos.map((x) => x.ph.src))];
  const sizes =
    srcs.length === 0
      ? []
      : await selectInBatches(srcs, (batch) =>
          db
            .select({ url: mediaAssets.url, width: mediaAssets.width, height: mediaAssets.height })
            .from(mediaAssets)
            .where(inArray(mediaAssets.url, batch)),
        );
  const sizeOf = new Map(sizes.map((s) => [s.url, s]));
  const measured = photos.filter((x) => sizeOf.get(x.ph.src)?.width);
  const small = measured.filter((x) => {
    const s = sizeOf.get(x.ph.src)!;
    return Math.min(s.width ?? 0, s.height ?? 0) < MIN_PHOTO_PX;
  });
  const sizeCheck = counted(
    "photo-size",
    "Photo sizes",
    measured.length - small.length,
    measured.length,
    [...new Map(small.map((x) => [x.product.id, x.product])).values()],
    `uploaded photos are at least ${MIN_PHOTO_PX} pixels on each side`,
  );
  const unmeasured = photos.length - measured.length;
  if (measured.length === 0) sizeCheck.status = "info";
  if (unmeasured > 0)
    sizeCheck.detail += ` ${unmeasured} photo${unmeasured === 1 ? " wasn't" : "s weren't"} uploaded through the admin, so ${unmeasured === 1 ? "its" : "their"} size isn't known.`;
  checks.push(sizeCheck);

  // Attributes the product's category template suggests.
  const templates = new Map((await listCategoryTemplates(db)).map((t) => [t.category.toLowerCase(), t]));
  const templated = rows.filter((r) => templates.get(r.category.toLowerCase())?.attributes.length);
  const missingAttrs = templated.filter((r) => {
    const have = new Set(r.attributes.map((a) => a.label.toLowerCase()));
    return templates.get(r.category.toLowerCase())!.attributes.some((a) => !have.has(a.label.toLowerCase()));
  });
  const attrCheck = counted(
    "attributes",
    "Product details for their category",
    templated.length - missingAttrs.length,
    templated.length,
    missingAttrs,
    "products in a category with suggested details have all of them filled in",
  );
  if (templated.length === 0) {
    attrCheck.status = "info";
    attrCheck.detail =
      "No category has suggested details yet. Add them to ask for the same facts on every product of a kind.";
  }
  attrCheck.fix = { label: "Category details", href: "/admin/catalogue/attributes" };
  checks.push(attrCheck);

  // Barcodes (GTIN): Google matches products by them; own-brand items may have none.
  const variants =
    ids.length === 0
      ? []
      : await selectInBatches(ids, (batch) =>
          db
            .select({ productId: productVariants.productId, barcode: productVariants.barcode })
            .from(productVariants)
            .where(and(variantSellable, inArray(productVariants.productId, batch))),
        );
  const titleOf = new Map(rows.map((r) => [r.id, r]));
  const noGtin = variants.filter((v) => !validGtin(v.barcode));
  const gtinCheck = counted(
    "gtin",
    "Barcodes (GTIN)",
    variants.length - noGtin.length,
    variants.length,
    [...new Set(noGtin.map((v) => v.productId))].map((id) => titleOf.get(id)!),
    "variants have a valid barcode. Items you make yourself have none: the feed then says so, which is fine",
  );
  if (gtinCheck.status === "todo") gtinCheck.status = "info";
  checks.push(gtinCheck);
  const ownBrand = rows.filter((r) =>
    r.attributes.some((a) => a.label.trim().toLowerCase() === "brand"),
  ).length;
  checks.push({
    key: "brand",
    title: "Brand",
    status: "info",
    detail: `Products show ${shop.name} as their brand${ownBrand > 0 ? `, apart from ${ownBrand} with a Brand detail of their own` : ""}. Add a "Brand" detail to a product made by someone else.`,
  });

  // Food: ingredients and allergens on food products; perishable products with no food information.
  const food = rows.filter((r) => r.food !== null);
  const noIngredients = food.filter((r) => !r.food!.ingredients.trim());
  const perishableNoFood = rows.filter((r) => r.food === null && r.returnRule === "perishable");
  checks.push(
    counted(
      "food",
      "Food information and allergens",
      food.length - noIngredients.length,
      food.length + perishableNoFood.length,
      [...noIngredients, ...perishableNoFood],
      "food products list their ingredients and allergens (perishable products without food information count as missing)",
    ),
  );

  // Policies.
  const example = /example/i;
  const sellerSet = !example.test(shop.seller.legalName) && !example.test(shop.seller.address.join(" "));
  const policyDone = [shop.legal.reviewed, sellerSet, !example.test(shop.supportEmail)].filter(
    Boolean,
  ).length;
  checks.push({
    key: "policies",
    title: "Policy pages",
    status: policyDone === 3 ? "ok" : "todo",
    done: policyDone,
    total: 3,
    detail:
      policyDone === 3
        ? "The delivery, returns, terms and privacy pages are filled in from your details and marked as reviewed."
        : [
            shop.legal.reviewed
              ? null
              : "Have the policy pages checked, then set legal.reviewed to true in src/shop.config.ts.",
            sellerSet ? null : "Put your business name and address in seller in src/shop.config.ts.",
            example.test(shop.supportEmail) ? "Set supportEmail in src/shop.config.ts." : null,
          ]
            .filter(Boolean)
            .join(" "),
    fix: { label: "See the returns page", href: `/${MARKET_CODES[0]}/legal/returns` },
  });

  // The Google feed of each market: built now, and checked for what Google requires.
  for (const code of MARKET_CODES) {
    const m = MARKETS[code];
    const feed = await loadGoogleFeed(db, m, opts.origin, {
      scope: opts.slugs ? { slugs: opts.slugs } : undefined,
    });
    const problems = googleFeedProblems(feed.items);
    const noImage = feed.excluded.filter((e) => e.reason.startsWith("no photo")).length;
    const left = feed.excluded.length;
    checks.push({
      key: `feed-${code}`,
      title: `Google feed: ${m.name}`,
      status: problems.length === 0 && noImage === 0 ? "ok" : "todo",
      done: feed.items.length - problems.length,
      total: feed.items.length,
      detail: `${feed.items.length} item${feed.items.length === 1 ? "" : "s"}, ${problems.length === 0 ? "every one with the fields Google requires" : `${problems.length} missing a required field`}.${left > 0 ? ` ${left} left out (${[...new Set(feed.excluded.map((e) => e.reason))].join("; ")}).` : ""}`,
      fix: { label: "Open the feed", href: `/feeds/google/${code}.xml` },
    });
  }

  // Settings.
  const placeholderUrl = isExampleHost(shop.url);
  checks.push({
    key: "site-url",
    title: "Shop address",
    status: placeholderUrl ? "todo" : "ok",
    detail: placeholderUrl
      ? "url in src/shop.config.ts is still example.com. Feeds, the sitemap and llms.txt use your real address once SITE_URL or the Vercel domain is set, but set it here too."
      : `Links in feeds, the sitemap and llms.txt point at ${shop.url}.`,
  });
  checks.push({
    key: "crawlers",
    title: "Who may read the shop",
    status: settings.searchEngines === "allow" ? "info" : "todo",
    detail: `Search engines: ${settings.searchEngines === "allow" ? "allowed" : "asked not to crawl (the shop won't appear in search)"}. AI crawlers: ${AI_CRAWLER_LABELS[settings.aiCrawlers].toLowerCase()}. Change discoverability in src/shop.config.ts.`,
    fix: { label: "robots.txt", href: "/robots.txt" },
  });
  checks.push({
    key: "shopping-agents",
    title: "Shopping assistants (MCP)",
    status: "info",
    detail: settings.shoppingAgents
      ? `On. Customers can add ${shop.name} to Claude or another AI assistant as a connector at ${opts.origin}${SHOPPING_MCP_PATH}, to search, compare and check products and get a cart link to pay on your site. Age-restricted products and medicines are never put in a cart this way. Turn off with discoverability.shoppingAgents in src/shop.config.ts.`
      : `Off. Turn on discoverability.shoppingAgents in src/shop.config.ts to let customers' AI assistants (Claude and others) search your products and make a cart for them to pay on your site, through ${opts.origin}${SHOPPING_MCP_PATH}. No sign-in, nothing private, rate limited.`,
    fix: { label: "What agents may do (agents.md)", href: "/agents.md" },
  });
  const sent = await indexNowStatus(db);
  checks.push({
    key: "indexnow",
    title: "IndexNow",
    status: "info",
    detail: settings.indexNow
      ? `On. ${sent.lastSentAt ? `Last sent ${sent.lastSentAt.toISOString().slice(0, 16).replace("T", " ")} UTC; ${sent.products} product${sent.products === 1 ? "" : "s"} known.` : "Nothing sent yet: the indexnow job sends changes once a day."}`
      : "Off. Turn on discoverability.indexNow in src/shop.config.ts to tell Bing and others about changes as they happen.",
  });
  return { checks, liveProducts: rows.length };
}

/** Whether the shop's address is still the template's example.com (or a subdomain of it). */
function isExampleHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "example.com" || host.endsWith(".example.com");
  } catch {
    return false;
  }
}
