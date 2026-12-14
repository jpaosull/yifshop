# Search engines and AI assistants

Every Yifshop shop explains itself to search engines and AI assistants, from live data and per market. It is on by default where it is safe: crawlers are welcome, nothing private is ever exposed, and IndexNow stays off until you switch it on. The settings are `discoverability` in `src/shop.config.ts`; the code is in `src/lib/discoverability/`. The admin's **Search and AI** page (`/admin/discoverability`) shows what is still missing.

## What the shop publishes

| Address | What it is |
| --- | --- |
| `/llms.txt` | The shop in brief for AI tools ([llms.txt](https://llmstxt.org)): name and description, markets and currencies, delivery and collection, policy pages, every product by category with its link and price per market and its availability, and links to the feeds, the API and `agents.md`. |
| `/llms-full.txt` | The same with each product in full (description, details, food information and allergens, questions and answers, returns rule, SKU and GTIN) and the policy pages' text. Policies from other markets are added only where they differ (delivery, returns). |
| `/agents.md` | What an AI agent may do here: read the feeds and the public API, the limits, that a person completes every purchase at checkout, what is never available (orders, accounts, stock counts, costs) and where to report a problem. |
| `/sitemap.xml` | Every market's home page, products, policy pages and your own footer pages, with `hreflang` alternates and `lastmod` from real update times (a product's own, its variants' and its prices'). Never carts, checkout, orders, accounts or the admin. |
| `/robots.txt` | Built from the crawler settings below. |
| `/feeds/google/<market>.xml` | The Google Merchant Center feed for one market (`ie`, `uk`, `eu`, `us`). |
| `/feeds/products.json` | An open catalogue: every market's products in full (`?market=uk` for one). |
| `/api/public/...` | The read-only public API, below. |
| `/indexnow-key.txt` | The IndexNow key, only while IndexNow is on (404 otherwise). |

These read the database on each request, like the rest of the catalogue (nothing is cached in the app, so an admin change shows at once). The feeds and text files send `Cache-Control: public, max-age=300, s-maxage=300` and `Last-Modified`, so a CDN or crawler may keep a copy for up to five minutes. `llms.txt` and `llms-full.txt` stop at 500 products and say so; the feeds list every product.

The shop's own `/llms.txt` is about what it sells. The template's developer docs are `llms.txt` and `llms-full.txt` at the root of the repository ([AI toolkit](ai-tools.md)).

## Structured data on the pages

- **Product pages**: a `Product` (or a `ProductGroup` with `hasVariant` when it has options) with an `Offer` per variant: price, sale price and its end, availability (`InStock`, `OutOfStock`, `PreOrder`, `BackOrder`), `gtin` from the variant's barcode, `sku`, `brand` (a "Brand" detail, or the shop's name), `additionalProperty` from the product's details, `hasMerchantReturnPolicy` (from `returnWindowDays`, at least the 14 legal days in Ireland, the UK and the EU, and "not returnable" for items marked so) and `shippingDetails` from the market's delivery rates (free over the threshold).
- **Home page**: `Organization` (name, logo, address, VAT number, support email) and `WebSite`.
- **Product and policy pages**: a `BreadcrumbList` matching the visible breadcrumb.

JSON-LD is written with `<`, `>`, `&` and line separators escaped (`serializeJsonLd`), so product text can never close the script element. Data blocks are never run by the browser, so they need no CSP nonce.

Every public page has a canonical address and `hreflang` alternates for the markets it exists in, with `x-default` the default market. A product only lists the markets it is priced in.

## Crawler settings

In `src/shop.config.ts`:

```ts
discoverability: {
  searchEngines: "allow",   // or "block": hides the whole shop and drops the sitemap line
  aiCrawlers: "allow",      // "search-only" or "block"
  googleFeed: { restricted: false, medicines: false },
  indexNow: false,
},
```

- `aiCrawlers: "search-only"` keeps out crawlers that collect pages to train models (GPTBot, ClaudeBot, CCBot, Google-Extended, Applebot-Extended, Bytespider, meta-externalagent, Amazonbot, cohere-training-data-crawler) and lets in the ones that fetch pages to answer a question with a link back (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User). `"block"` keeps out both lists. The lists are in `src/lib/discoverability/config.ts`.
- Every crawler let in gets the same rules: the shop, feeds, `llms.txt`, `agents.md` and `/api/public/`, never `/admin`, `/account`, `/api/` (other than the public API), carts, checkout or order pages.
- Turnstile only guards forms (POST), and no rate limit applies to pages or the small text files, so crawlers are never blocked. The public API has a per-IP limit, and so do the heavy files built from the whole catalogue (`products.json`, the Google feeds, `llms-full.txt`): 20 a minute per IP (`publicFilePerIp`), far more than any crawler needs from a file the CDN caches. Those files ignore any query they don't use by redirecting to the clean address (`?market=` stays on `products.json`), so `?x=1` can't get round the cache.

## The Google feed

One `<item>` per variant, with `g:id` (the SKU), title, description, link (opening that variant), `image_link` and `additional_image_link`, availability (`in_stock`, `out_of_stock`, `preorder` with `availability_date` when the expected date reads as one, `backorder`), `price` and, during a sale, `sale_price` with `sale_price_effective_date`, `brand`, `gtin` (only a valid one) or `mpn` (an "MPN" detail), else `identifier_exists` no, `item_group_id` for products with options, colour and size from the options, `product_type`, `shipping` per country and method, and `product_detail` from the details.

Left out: drafts, hidden and switched-off variants, coming-soon products, variants not sold in that market, products with no photo, and, unless `googleFeed` allows them, age-restricted products and medicines (Google's rules for these differ by country; check them before switching on). The Search and AI page builds every market's feed and lists missing required fields.

To use it: in Merchant Center, add a product source by scheduled fetch from `https://<your shop>/feeds/google/ie.xml` (one per market and country).

## Public API, version 1

Read-only, no sign-in, CORS open (`GET` and `OPTIONS` only, no credentials), 60 requests a minute per IP (`publicApiPerIp` in `src/lib/security/rate-limit.ts`; a 429 carries `Retry-After`). Every answer has `"version": "1"`; a breaking change will get a new version and a new path.

| Request | Answer |
| --- | --- |
| `GET /api/public/products?market=ie&category=&availability=&q=&page=1&per_page=24` | Products shown in the market, in the home page's order. `availability`: `available`, `preorder`, `coming_soon`. `per_page` up to 100. `next` is the next page's address, or null. |
| `GET /api/public/products/<slug>?market=ie` | One product in full, with questions, food information and downloads. 404 if it isn't shown in that market. |
| `GET /api/public/policies?market=ie` | The seller, whether checkout is open, the countries delivered to, the returns window, delivery and collection options, and each policy page as Markdown. |

A bad query gets a 400 with `error: "bad_request"` and the reason. Only what a product page already shows anyone is included: never cost, stock counts, purchase limits, suppliers, internal ids or anything about customers.

## Shopping MCP server

With `shoppingAgents: true` under `discoverability` in `src/shop.config.ts` (off by default), the shop also serves an MCP server for customers' AI assistants at `/api/mcp/shop`: no sign-in, Streamable HTTP, CORS open. Its tools search and compare products, check availability, delivery and policies, and make a cart the customer opens from a link to check out and pay. It reads the same data as this API, never anything private, and returns the shop's own text inside `merchant_provided`. `/llms.txt` and `/agents.md` list it only while it is on, and the Search and AI page says whether it is. Details, limits and how a customer adds it to Claude: [docs/mcp.md](mcp.md), "For shoppers' AI assistants".

## IndexNow

Off by default. With `indexNow: true`, the `indexnow` job (daily on Vercel Cron, or `pnpm jobs run indexnow`) tells Bing, Yandex, Seznam, Naver and others about product pages published, changed (including a price) or taken down since the last run. What was sent is kept in `indexnow_products`, so a product is sent again only when it changes; a draft that was never live is never sent; a refused call is sent again next run, and admin saves never wait for it. The key is derived from `BETTER_AUTH_SECRET` with an HMAC and a fixed label (so the public key reveals nothing about the secret), or set your own with `INDEXNOW_KEY` (8 to 128 letters, digits or dashes; `pnpm launch:check` warns when it is set but isn't one, and it is then ignored). It does nothing while the shop's address is local or a `.test` name.

## The Search and AI page

`/admin/discoverability` (anyone with `catalogue:read`) counts, with percentages, how many live products have a description of a sentence or two, a photo, alt text on every photo, photos at least 800 pixels (for uploads, whose size is known), the details their category's template suggests, a barcode, a brand, and food information for food products. It checks the policy pages and seller details, builds each market's Google feed and checks its required fields, and shows the crawler and IndexNow settings, with links to fix each. The MCP tool `discoverability_report` returns the same.

## Tests

`test/discoverability/`: robots per setting, JSON-LD shape and escaping, canonical and hreflang, the sitemap, `llms.txt`, `llms-full.txt` and `agents.md` from test products, the feeds (well-formed XML, required fields, exclusions), the public API (nothing private, the limit, CORS), the shopping MCP server listed only while on, IndexNow with a fake endpoint, and the Search and AI report.
