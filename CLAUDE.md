# Yifshop: notes for Claude

A reusable template for small online shops. A single Next.js 16 app (App Router, Cache Components on), React 19, Tailwind 4, Drizzle with Postgres, Stripe, Better Auth for customers and a separate sign-in for staff. `README.md` has the overview and the launch checklist; `docs/features.md` (sales, pre-orders, subscriptions), `docs/tax.md` (tax), `docs/operations.md` (fulfilment, stock, jobs), `docs/deploy.md` and `docs/updating.md` (template releases) have the detail. To make this template someone's shop, use the `new-shop` skill (see "Skills and recipes" below).

`AGENTS.md` is written by `next dev`: this Next.js version differs from older ones, so read the guide in `node_modules/next/dist/docs/` before changing routing, caching or config.

## Commands

- `pnpm check` runs types, lint and tests. Run it before saying work is done.
- `pnpm yifshop` lists every command below in one place (`pnpm yifshop <command> --help`); the old script names still work. Commands are in `scripts/yifshop-commands.ts`. `docs/ai-tools.md` covers it, `create-yifshop/` (not part of the app) and the plugin in `plugins/yifshop/`. After adding or changing a doc or skill, run `pnpm yifshop docs` to refresh `llms.txt` (repository root; a running shop serves its own `/llms.txt` about what it sells, `docs/discoverability.md`).
- `pnpm quickstart` sets up a fresh copy (database, test database, first admin). `pnpm db:setup` creates, migrates and seeds the local database and prepares the test one; tests need it. `pnpm db:start` runs Postgres in Docker.
- After changing `src/db/tables/*`, run `pnpm db:generate` and commit the new file in `drizzle/`. Never edit an applied migration.
- `pnpm admin dev-login --email ...` prints a link that signs you in to `/admin` locally (local database only; add `--base http://localhost:3001` if the dev server is on another port). On a deployed shop with no admin yet, `/admin/setup` creates the owner (guarded by `SETUP_TOKEN`).
- `pnpm jobs run <job|all>` runs the scheduled jobs (`src/lib/jobs`, also called by Vercel Cron); `pnpm launch:check` lists what blocks going live.
- `pnpm product add --file product.json [--dry-run]` adds or updates one product by slug through the admin's catalogue functions (`src/lib/catalog/import.ts`). Format: the `add-product` skill.

## Rules that hold everywhere

- **This is a template.** Nothing specific to one shop belongs outside `src/shop.config.ts`, `src/db/seed.ts`, `public/`, the shadcn theme tokens on `:root` in `src/app/globals.css` and the colours in `src/app/_brand/site.ts`. Read the shop's name and details from `shop`, never hard-code them.
- **Money** is integer minor units plus an ISO currency (`src/lib/money`). Never floats, never converted between currencies for display.
- **Prices** come from the database per variant and market at the moment they are used, always through `getEffectivePrices` (`src/lib/catalog/pricing.ts`), which applies a sale while its window is open and works out the was-price (in IE and EU the lowest price of the 30 days before the sale, from the append-only `price_history`). Admin price and sale changes write `price_history`. The cart and checkout never trust a price, a product field definition or stock sent by the browser.
- **Tax** follows where the business is based (`seller.country`), where the owner says it is registered (`tax_registrations`, answered in the admin under Settings, Tax) and where the goods go, never the market: `taxPosition` in `src/lib/tax/position.ts` decides, `rates.ts` holds the rates by kind of goods (`products.tax_class`), and every caller prices through `getTaxCalculator` with `loadTaxContext`. Nobody is asked to type a rate, and anything shown to the owner about tax is in plain words from `src/lib/tax/explain.ts` (no jargon: `docs/tax.md`).
- **Order status** changes only through `moveOrder` (`src/lib/orders/status.ts`), which enforces the allowed steps and writes the status log. The status log and the audit log are append-only (database triggers).
- **Input** from forms and webhooks is validated with zod before use. Admin changes go through the `MutationSpec` pattern in `src/lib/auth/admin/mutations.ts`, which checks the role and writes the audit log.
- **Customer data** is always read scoped to its owner (signed-in customer, or the guest token for that order).
- **Modules** (`src/modules`, `docs/modules.md`): features a shop may not want (age-restricted goods, medicines) are modules. Core never imports from `src/modules/<name>`: it asks every module through the hooks in `src/lib/modules` (registry, types), and the one list of installed modules is `src/modules/index.ts`. Removing one is deleting its folder and its line there; `pnpm modules:check` proves core still type-checks (and with `--test` passes its tests) without each.
- **Age-restricted products** (alcohol, tobacco, nicotine; `src/modules/age-restricted`) are always checked server-side per market (`restrictedSaleCheck`, the date of birth at checkout, minimum unit pricing) and never paid through Stripe. Off everywhere until `restricted` in `src/shop.config.ts` switches a category on: `docs/restricted-products.md`.
- **Medicines** (general sale and pharmacy-only; never prescription-only; `src/modules/pharmacy`): every medicine check (market, duplicate ingredients, clash rules, limits, health answers) runs on the server at cart, checkout, payment and order creation, never trusting the browser. Health answers are special-category personal data: stored only on order lines, shown only with `medicines:review`, never logged or audited in clear, included in export and erasure. Off everywhere until `medicines` in `src/shop.config.ts`: `docs/medicines.md`.
- **Secrets and settings** are read only in `src/lib/security/env.ts`. The app must build and run locally with no env file.
- **MCP tools** (`src/lib/mcp`, the shop's MCP server at `/api/mcp`, see `docs/mcp.md`) call the same lib functions and permission checks as the admin screen they mirror (writes run the admin's `MutationSpec`), never their own business logic, and return customer-typed text only inside `customer_provided`.
- **Colours** use the shadcn theme tokens only (`background`, `foreground`, `primary`, `muted`, `muted-foreground`, `accent`, `border`, `input`, `ring`, `destructive`, ...; hover on primary is `bg-primary/90`), never raw palette classes, so a new shop can be re-themed in one place. The storefront's theme (colours, radius, fonts) is `:root` in `src/app/globals.css`; the admin has its own fixed theme under `:root:has([data-admin])` and its own font, so a shop's design never changes the admin. UI is built from shadcn/ui in `src/components/ui` (Base UI, lucide icons).

## How pages render

Cache Components is on and nothing is cached: the catalogue is read from the database per request.

- The home page is a static shell; the parts that read the market or the database sit inside `<Suspense>`.
- The product page, cart, checkout, order and account pages export `instant = false` and render per request. Private pages use a strict nonce Content-Security-Policy set in `src/proxy.ts`.
- If you add caching to the catalogue, every admin change to products, prices or stock must refresh it.

## Product model

- A product has photos, a summary, a description, a category (which picks its tax rate) and `fields`: what the customer fills in per item (`text`, `textarea`, `date`, `select`). Answers are validated against the fields in `src/lib/cart/personalisation.ts` and stored on the cart line and order line with a snapshot of the fields.
- A product's `availability` is `available`, `preorder` or `coming_soon`, with an optional free-text `expected` (`src/lib/catalog/availability.ts` holds the wording). A pre-order is an ordinary paid order whose line stores `preorder` and `expected` as the customer saw them; nothing is charged later. A coming-soon product can't be added to a cart, may have no variant or price, and collects sign-ups in `waitlist` (one row per email, market and product; `notifyProductWaitlist` emails each once).
- A variant is what is bought: SKU, optional name, weighted-average cost, and a price per market. Stock is held per location (`inventory_levels`: on hand and committed). Every change goes through `src/lib/inventory` and is written to the append-only `stock_movements` ledger; never update levels directly. `product_variants.stock` is a cache of available-to-sell (`null` means not counted) kept in step by the inventory core. Orders reserve (commit) stock at a location when created and release it on cancel.
- Photos are `products.photos` (`[{ src, alt }]`, first is the main one; `src` is a path under `public/` or an https URL). The admin uploads through `/api/admin/media` into `src/lib/media` storage: Cloudflare R2 (`R2_*` in `env.ts`), or `public/uploads/` in development only. Every upload is a `media_assets` row; the `cleanup` job deletes uploads nothing points at after 7 days, so removing a photo never deletes its file at once.
- Operations (fulfilment with partial shipments, returns, purchase orders and suppliers, transfers) are described in `docs/operations.md`. `startFulfilment` in `src/lib/orders/create-from-payment.ts` is the place to hand off to an outside supplier.

## Tests

`test/` runs against a separate database (`<shop id>_test`). Tests never truncate tables; each makes its own uniquely named rows. Fake the payment gateway and email, never call Stripe or Resend from a test.

## Skills and recipes

Skills (in `.claude/skills/`): `new-shop` to turn this template into the user's shop; `add-product` to add or change products (seed before launch, `pnpm product add --file <json>` on a running shop); `customise-shop` for "change the colours / name / delivery / home page / this text" (a table of request, file, how, check); `design-storefront` for a new look or a redesigned page (brief, where each part lives, the rules a design keeps, home page sections, how to check).

Code changes that come up often:

- **Add a page**: `src/app/[market]/<name>/page.tsx`, text from `shop` where it applies, then a `footerLinks` entry in `src/shop.config.ts`.
- **Add a product field type**: the `ProductField` type in `src/db/tables/catalog.ts` (jsonb, no migration), `fieldSchema` in `src/lib/catalog/admin.ts`, the field schema in `src/lib/checkout/quote.ts`, the check in `src/lib/cart/personalisation.ts`, the inputs in `src/components/cart/AddToCartForm.tsx` and `src/components/checkout/SelfServiceForms.tsx`. Test in `test/checkout/`.
- **Add a market** (a new country): a `MarketCode`, `MarketKey` and entry in `MARKETS` in `src/lib/markets.ts`, its rates in `src/lib/tax/rates.ts` (and a case in `taxPosition` if its tax works differently), its `SHIPPING` row in `src/db/seed.ts`, each module's rules for it (`src/modules/age-restricted/markets.ts`, `src/modules/pharmacy/markets.ts`), then list it in `markets` in `src/shop.config.ts`. Prices and the admin switch per market follow from the key.
- **Change an email**: the text is in `src/lib/email/*`, `src/lib/auth/email.ts`, `src/lib/subscriptions/emails.ts` and `src/lib/newsletter/email.ts`. Escape anything a customer typed with `escapeHtml`.
- **Add an admin screen**: a page in `src/app/admin/(console)/<slug>/` that calls `requireAdmin(permission)`, an entry in `ADMIN_SECTIONS` (`src/lib/auth/admin/roles.ts`), and each change as a `MutationSpec` plus function wired with `adminAction` (`src/lib/admin-data/action.ts`). Test with `run` from `test/admin/helpers.ts`.
