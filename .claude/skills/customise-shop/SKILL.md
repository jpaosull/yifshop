---
name: customise-shop
description: Change something about this Yifshop shop: its name or details, colours, font, logo, home page, markets and prices, delivery rates, delivery or collection days and click and collect, tax, emails, footer links and pages, newsletter, discounts, stock, payment options, age-restricted products (alcohol, tobacco, vapes), medicines, or opening checkout. Use for "change the colours", "change the name", "change delivery prices", "edit the home page", "change this text", and similar.
---

# Change something about the shop

Find the request in the table, change the file it names, and check it the way the last column says. Each row says whether it is a **code** change (commit and deploy it) or an **admin** change (done at `/admin` on the running shop, stored in its database).

Rules that always hold (from `CLAUDE.md`):

- Shop-specific values live only in `src/shop.config.ts`, `src/db/seed.ts`, `public/`, the tokens on `:root` in `src/app/globals.css` and `BRAND` in `src/app/_brand/site.ts`. Read the shop's name and details from `shop`; never type them into a component.
- Colours are theme tokens (`bg-primary`, `text-muted-foreground`, ...), never raw palette classes.
- Money is integer minor units (1600 is 16.00).
- Re-running `pnpm db:seed` on a live shop overwrites its products. On a live shop, change data in `/admin`.

After any code change, run `pnpm check`. For anything visible, also run `pnpm dev` and look at the page.

## Lookup table

| Request | Where | How | Kind | Check |
| --- | --- | --- | --- | --- |
| Shop name, tagline, description, URL | `src/shop.config.ts`: `name`, `tagline`, `description`, `url` | Edit the values. `id` names the cookies and local database: change it only before launch. | code | Header, footer, page title, `/opengraph-image` |
| Seller, legal details, VAT number | `src/shop.config.ts`: `seller`, `legal` | Edit. Set `legal.reviewed` to true only once the legal pages have been checked. | code | Footer and the legal pages (`legal` in `shop.config.ts` says where they are) |
| Support email | `src/shop.config.ts`: `supportEmail` | Edit. The address emails are sent from is `EMAIL_FROM` in the environment, not this. | code | Footer; an order email in the terminal |
| Order number prefix | `src/shop.config.ts`: `orderPrefix` | Upper-case letters and digits. Change before launch. | code | Place a test order |
| Colours | `:root` in `src/app/globals.css`; `BRAND` in `src/app/_brand/site.ts` | Change token values, keep the names. Copy `foreground`, `muted`, `muted-foreground`, `border` into `BRAND`, which draws the icons and share card. Keep text on `primary` readable (contrast 4.5:1). | code | Home, product, cart, checkout, `/admin`; `/icon`, `/opengraph-image` |
| Font | `src/app/layout.tsx` | Swap `Inter` for another `next/font/google` font, keeping `variable: "--font-sans-face"`. A separate heading font: the comment there explains. | code | Any page |
| Logo | `src/app/_brand/logo.tsx` (`LogoMark`) | Replace the drawing. An image file goes in `public/`. | code | Header, footer, error pages |
| Favicon and app icons | `src/app/_brand/mark.tsx` (`markImage`), used by `src/app/icon.tsx`, `icon1.tsx`, `apple-icon.tsx`; `src/app/favicon.ico` | Change `markImage`, and replace `favicon.ico`. | code | `/icon`, `/apple-icon`, the browser tab |
| Share card | `src/app/_brand/og.tsx` (`shareImage`), used by `src/app/opengraph-image.tsx` | Edit the layout; text comes from `shop`. Product pages use their first photo. | code | `/opengraph-image` |
| Home page: one product or a list | `src/shop.config.ts`: `home` | `"catalogue"`, or `{ product: "<slug>" }` for a one-page shop. | code | `/ie` (or the default market) |
| Home page copy and layout | `src/app/[market]/page.tsx` | The heading is `shop.tagline`, the line under it `shop.description`. Change the layout here; keep the database reads inside `<Suspense>`. | code | The home page |
| Product order on the home page | `sortOrder` per product | In the seed (array order), with `pnpm product add`, or in `/admin/catalogue`. | code or admin | The home page |
| Product photos | Live shop: admin, product page, Photos card (needs R2, `docs/deploy.md` "Photo storage"). Before launch: files in `public/products/`, listed in `src/db/seed.ts` | Upload, reorder, set alt text, save the product. Before launch, see the `add-product` skill. | admin or code | The product page and cards |
| Products, prices, photos, sale, pre-order | See the `add-product` skill | | code or admin | |
| Which markets | `src/shop.config.ts`: `markets` | Pick from `ie`, `uk`, `eu`, `us`, default first. Each needs prices on its variants and a delivery rate. A new country is a code change: see "Recipes" in `CLAUDE.md`. | code | `/<market>` for each |
| Prices per market | Each variant's prices | Seed `prices`, `pnpm product add`, or the product page in `/admin/catalogue`. Each market has its own price in its own currency; nothing is converted. | code or admin | Product page in each market |
| Delivery rates | `SHIPPING` in `src/db/seed.ts` (first seed only); `/admin/shipping` | The seed never changes a rate that exists. After the first seed, change rates in `/admin/shipping`. | admin (code before first seed) | Cart and checkout in each market |
| Free-delivery threshold | `/admin/shipping`: "free over" on the rate | Minor units in that market's currency. The seed doesn't set it. | admin | The cart shows "Spend X more for free delivery" |
| Tax category of a product | `PRODUCT_TAX_CATEGORY` in `src/lib/tax/rates.ts`; the product's `category` | Map the category to `reduced` or `zero`. Rates are in the same file. Every rate is to be confirmed with an accountant. | code | Checkout totals; `test/tax.test.ts` |
| Change window after an order | `src/shop.config.ts`: `holdMinutes` | Minutes; 0 turns it off. | code | Order page after a test order |
| Customer returns window | `src/shop.config.ts`: `returnWindowDays` | Days after delivery; 0 means only staff open returns. | code | Order page of a delivered order |
| Ways to pay by card, wallet, Klarna, iDEAL and so on | The Stripe Dashboard: Settings, Payment methods; express buttons with `expressCheckout` in `src/shop.config.ts` | Checkout shows every method turned on in Stripe; redirect methods come back to the confirmation page. Apple Pay needs the domain registered with `pnpm stripe:setup --url https://...`. `expressCheckout: { cart: true, product: false }` puts Apple Pay, Google Pay and Link buttons on the cart (and, with `product: true`, product pages). Subscriptions only get methods Stripe can save. `docs/deploy.md`, "Payment methods". | Stripe dashboard and code | Checkout's payment choices; the cart page on a phone with a wallet (HTTPS only) |
| Bank transfer or cheque | `src/shop.config.ts`: `offlinePayment` | `enabled: true`, a `label` and the `instructions` lines. Staff mark the order paid in `/admin/orders`. | code | Checkout shows the option; the order page shows the instructions |
| Footer links | `src/shop.config.ts`: `footerLinks` | `{ label, href }`; `href` is a path inside the market (`/about`) or a full URL. | code | Footer |
| A new page (about, FAQ) | `src/app/[market]/<name>/page.tsx` | A server component that reads text from `shop` where it can. Add it to `footerLinks`. | code | `/ie/<name>` |
| Email wording | `src/lib/email/` (orders, shipping, returns, back-in-stock), `src/lib/auth/email.ts` (sign-in links), `src/lib/subscriptions/emails.ts`, `src/lib/newsletter/email.ts` | Edit the text. Keep `escapeHtml` on anything a customer typed. | code | With no `RESEND_API_KEY`, emails print in the `pnpm dev` terminal |
| Newsletter | `src/lib/newsletter/text.ts` (consent wording); `src/components/layout/NewsletterSignup.tsx` (the footer form); `/admin/newsletter` (subscribers) | Change the wording in `text.ts` only: each consent stores the text shown. | code and admin | The footer form; `/admin/newsletter` |
| Click and collect | `/admin/locations`, open a location: "Click and collect" | Tick "Customers can collect here", give opening hours, instructions, how long orders take to get ready and a fee per market (0 free, blank not offered). The location needs "Sells online" and a country. `docs/delivery-dates.md`. | admin | Checkout shows "Delivery or collection" |
| Delivery or collection days, time slots, cut-off, closed dates, daily capacity | `/admin/delivery-dates`; a product's notice and daily limit on its page ("Dates and capacity") or `noticeDays` / `dailyLimit` with `pnpm product add` | Per market and per method; "Not offered" by default. Times use `timeZone` in `src/shop.config.ts`. `docs/delivery-dates.md`. | admin | Checkout shows "When to deliver"; `/admin/due` lists orders by day |
| Gift options, gift wrap, gift receipt | `/admin/gifts` | Per market: tick "Offer This is a gift", set the gift wrap price (minor units; empty no wrap, 0 free). Never offered with age-restricted items or medicines. Leave a product out of gift wrap on its page. `docs/returns-gifts-details.md`. | admin | Checkout shows "Gift" |
| Items that can't be returned | The product's page in `/admin/catalogue`: "Returns and gift wrap"; or `returnRule` with `pnpm product add` | Perishable, personalised, sealed for hygiene or your own reason. Shown before payment; the returns policy page then mentions it. `docs/returns-gifts-details.md`. | admin | The product page and cart line |
| Product details, Q&A, food and allergens, downloads | The product's page in `/admin/catalogue`; suggested details per category in Products > Detail templates | See the `add-product` skill for the file keys. | admin or code | The product page's Details section |
| Discount codes | `/admin/discounts` | Percent, fixed amount or free delivery, with markets, dates and limits. | admin | Apply the code in the cart |
| A sale | The product's page in `/admin/catalogue` ("Put on sale") | Rules in `README.md`, "Sales". | admin | Product card shows the sale badge |
| Stock | `/admin/inventory` | Counts, adjustments, transfers. Changes go through the stock ledger; never update levels in SQL. Flows: `docs/operations.md`. | admin | `/admin/inventory/<variant>` |
| Stock locations | `/admin/locations` | Add a warehouse or shop; set the default and which ones fulfil orders. | admin | `/admin/locations` |
| Address lookup at checkout ("Find your address") | `GOOGLE_PLACES_API_KEY` in the environment; `ADDRESS_LOOKUP_PROVIDER`, `ADDRESS_LOOKUP_DAILY_LIMIT` | A server key for Google's Places API (New), restricted to that API (not by website). Setting it turns the lookup on; `ADDRESS_LOOKUP_PROVIDER=none` turns it off. Daily cap for the shop, default 2000. Typed addresses go to Google: the privacy page template says so. Locally, `ADDRESS_LOOKUP_PROVIDER=fake` tries it without a key. `docs/deploy.md`, "Address lookup". | environment | Checkout shows "Find your address"; type "main" with the fake |
| Open or close checkout | `CHECKOUT_ENABLED` in the environment | `true` opens it. Unset means closed in production and open locally. Closed: visitors see an "opening soon" sign-up. | environment | Cart and checkout |
| Turn a market on or off | `/admin/markets` | The switch per market. The UK also stays closed until `UK_VAT_REGISTERED` and `UK_VAT_NUMBER` are set (`src/lib/checkout/uk.ts`). | admin | Checkout in that market |
| Sell alcohol, tobacco or vapes | `src/shop.config.ts`: `restricted` (`markets`, `ageGate`, `warnings`, `noDiscounts`); legal ages and minimum unit prices in `src/lib/markets.ts`; `RESTRICTED_PAYMENT_PROVIDER` and `AGE_VERIFICATION_PROVIDER` in the environment | Off everywhere by default. Switch a category on per market only once the owner confirms they are licensed there; Stripe won't take these orders, so they also need a restricted-goods provider or `offlinePayment`. Read `docs/restricted-products.md` with them first (it is not legal advice). Mark products with the `add-product` skill. | code and environment | `/admin/markets` (Age-restricted products); the age gate and a product page in that market; `pnpm launch:check` |
| Sell non-prescription medicines | `src/shop.config.ts`: `medicines` (`markets`, `pharmacyOnlyReview`, `noDiscounts`, `commonLogo`); regulators per market in `src/lib/markets.ts`; `MEDICINE_INTERACTIONS_PROVIDER` in the environment | Off everywhere by default. Switch a category on per market only once the owner confirms they are registered with the medicines regulator there; pharmacy-only needs a pharmacist (an admin with the pharmacist role). In EU and Irish markets set `commonLogo.registerUrl` and the official logo image the regulator issued (never draw one). Read `docs/medicines.md` with them first (it is not medical or legal advice). Mark products with the `add-product` skill. | code and environment | a medicine's product page and the footer logo in that market; `/admin/pharmacy`; `pnpm launch:check` |
| Parcel size for labels | `src/shop.config.ts`: `parcel` | Used when a variant has no weight. | code | Buying a label in `/admin/fulfilment` |
| Limits on product options | `src/shop.config.ts`: `variantLimits` | `maxValuesPerOption` (default 100) and `maxVariantsPerProduct` (default 250). At most 3 options per product is a database rule. Adding options and values to products: the `add-product` skill. | code | Generating variants in `/admin/catalogue` |
| Most products on the home grid | `src/shop.config.ts`: `productGridLimit` | Default 500, in shop order. Only matters for a very large catalogue. | code | The home page |
| "Only 3 left" on the product page | `src/shop.config.ts`: `lowStockShown` | Shown when a variant's available stock is at or below this figure (5 by default). `null` turns it off shop-wide; a variant's own figure (admin, variant page, "Selling") overrides it, 0 there means never. | code | A product with a few units counted |
| Sell only part of the stock, limits per order or customer, keep selling when out of stock | Admin: variant page ("Selling"), product page ("Purchase limits"), Inventory ("Hold back"), Locations ("Sells online") | Data, not code: see "How much is offered for sale" in `docs/features.md`. Blank everywhere means sell everything. | admin | The product page and cart |

## Where the docs are

- `README.md`: sales, pre-order and coming soon, subscriptions, commands, where things are, and "Before you take real money".
- `docs/operations.md`: stock, fulfilment, returns, purchasing, subscriptions.
- `CLAUDE.md`: the rules and the recipes for code changes.
