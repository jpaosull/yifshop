# Modules

Some features only some shops want. Selling alcohol, tobacco and vapes, or non-prescription medicines, needs
licences, rules per market, extra checkout steps and its own admin screens. A shop that never sells them
should not have to carry that code. So each of these features is a **module**: a folder in `src/modules`
holding all of its code, pages, tables and tests. Core (everything else) never names a module. Instead it asks
every installed module through a small set of hooks.

| Module | Folder | What it is | Docs |
| --- | --- | --- | --- |
| Age-restricted goods | `src/modules/age-restricted` | Alcohol, tobacco and nicotine: rules per market, the date of birth step, the entry age gate, the restricted-goods payment provider, age verification | [restricted-products.md](restricted-products.md) |
| Pharmacy | `src/modules/pharmacy` | Non-prescription medicines: ingredients and clash rules, health questions, limits, the pharmacist's review queue, the EU common logo | [medicines.md](medicines.md) |

Both are installed in the template, and both are **off everywhere** until switched on in
`src/shop.config.ts`. Installed but switched off, a module changes nothing a customer sees.

## Before you remove a module

Checks and payments name their module's kind or provider, so once the module is gone nothing in the shop
can decide those checks or follow and refund those payments. Drain it first, with the module still installed
and switched off in `src/shop.config.ts` (no new orders for it):

1. **Finish pending checks.** Decide every waiting age check or pharmacist review (the order page, or
   `/admin/pharmacy`). One left over can still be decided by hand afterwards, but only by staff.
2. **Wait for open payments.** Payments through the module's provider (the age-restricted module's
   restricted-goods provider) that are still to be paid or confirming need the provider's webhooks and the
   `payments` job, which go with the module.
3. **Keep the provider's credentials while refunds are likely.** The shop refunds a payment through the
   provider that took it. Once the module is gone a refund of one of those fails (a `refund_failed`
   exception): refund it in the provider's own dashboard instead, and note it on the order.

`pnpm launch:check` (with the shop's database) reports what is left: orders waiting for a check no installed
module decides (warning), open payments under a provider nothing can reach (failure) and paid ones that
can't be refunded from the shop (warning). `src/lib/modules/removal.ts` works it out.

## Removing a module

A shop that will never sell what a module is for can delete it:

1. Delete its folder, `src/modules/<name>`, and its tests, `test/modules/<name>`.
2. Delete its line (and its import) in `src/modules/index.ts`.
3. Run `pnpm check`.

`pnpm modules:check` does this on a scratch copy of the shop for each module, and for all of them together,
and type-checks each copy. `pnpm modules:check --test` also runs the tests in each copy. Nothing in the real
shop changes. Use it before you delete a module, and after you change one.

What stays:

- **Its tables.** No migration is needed, and existing migrations in `drizzle/` never change. The pharmacy's
  tables (`product_medicines`, `medicine_ingredients`, ...) simply sit unused.
- **Its columns on core's tables.** Products keep `restricted`, `min_age` and `medicine`, variants keep
  `volume_ml` and `abv_bp`, and orders and their lines keep the columns the modules wrote. These were on
  core's tables before modules existed, and moving them would need a migration that breaks existing shops.
- **Personal data it wrote.** Dates of birth (`orders.birth_date`, `age_declared_at`) and health answers
  (`order_lines.health_answers`), and their copies in payments' checkout snapshots, are still in the
  customer's export and erased with their account or by email. That is core's job, not the module's
  (`src/lib/modules/personal-data.ts`, the one place core names these columns), so it never depends on what
  is installed. Health answers are only ever counted in the audit log.
- **Products still marked for it.** They are **never sold**. A product with `restricted` or `min_age` set, with
  the age-restricted module gone, or with `medicine` set, with the pharmacy gone, has no sellable variant
  (`src/lib/modules/claims.ts`, used by `variantSellable`). It can't be added to a cart, a cart that already
  holds it can't be paid for, and the shop doesn't show it. `test/modules/removed.test.ts` proves this.

To put a module back, restore its folder and its line from git.

## How core asks the modules

Core reads the list in `src/modules/index.ts` only through `src/lib/modules/registry.ts` (`shopModules()`).
It reads it lazily, never when a file is imported. A module is a `ShopModule` (`src/lib/modules/types.ts`):
an id, a name, and whichever of these hooks it needs.

| Hook | What the module answers | Where core asks |
| --- | --- | --- |
| `productColumns`, `variantColumns` | Its own product and variant columns, read with the product | `src/lib/catalog`, the cart, pricing |
| `canSell` | May this product be sold in this market (and why not) | the product page, adding to a cart (`src/lib/cart/cart.ts`) |
| `canAdd` | May this line join this cart (subscriptions, mixing) | adding to a cart |
| `pricing` | Checks per line before and after the price, the line's own fields, checks over the whole cart (limits, clashes, minimum unit price) | `priceCart` (`src/lib/checkout/pricing.ts`): the cart page, checkout, payment, order creation |
| `lineExclusion` | This line can't be sent as a gift, paid with express buttons, or discounted | gifts, express checkout, discount codes |
| `productExclusion` | This product can't have subscribe & save, a renewal, collection, express buttons, or be put in a cart by a shopper's AI assistant | subscriptions, renewals, collection, the product page, the shopping MCP server |
| `checkout` | Its form fields (`argsFromForm`), their server-side check and what is stored (`prepare`, into the payment's snapshot), and whether the card may take the order (`cardRefusal`) | `src/lib/checkout/actions.ts`, `start-payment.ts` |
| `payment` | Its own payment provider: start a payment, refund, webhook (`/api/webhooks/payments/<name>`), the confirmation page, the payments job | checkout, refunds, `src/app/api/webhooks/payments/[provider]`, `order/confirmed` |
| `orders` | Columns and checks for the new order, what to do once it is written (in the same transaction) and after (`afterCreate`), check labels, which checks staff may decide (a kind named in `checkLabels` or `staffDecides` is the module's) | `src/lib/orders/create-from-payment.ts`, `fulfil.ts`, `checks.ts` |
| `jobs` | Its part of the `orders` and `payments` jobs | `src/lib/jobs` |
| `launch` | What `pnpm launch:check` says about its settings and catalogue | `scripts/launch-check.ts` |
| `discoverability` | Facts on the public product, a line in its llms text, why the Google feed leaves it out, and the words core uses about all modules' products | `src/lib/discoverability`, the shopping MCP server |
| `catalogue` | Price checks when staff change prices, what a new variant copies | `src/lib/catalog/admin.ts`, `options-admin.ts` |
| `productFile` | Its keys in a product file (zod schemas), the permission and API scope each needs, and how each is saved (through its own `MutationSpec`) | `src/lib/catalog/import.ts` (`pnpm product add`, `upsert_product`) |
| `seedProduct` | Its details of a seeded product | `src/db/seed.ts` |
| `admin` | Its permissions, API token scopes, and admin sections with pages. A section may say where it sits in the sidebar: `parent` (a section it is listed under), `area` (`main`, `channels` or `settings`), an `icon` (lucide name, kebab-case) a one-line `description` for the Settings page, and `listed()` to leave it out of the sidebar and Settings page while the shop doesn't use it (it still opens by its address and in the search). None may repeat a key core or another module already has: `permissions()`, `scopeInfo()` and `adminSections()` throw (`mergeModuleKeys` in the registry) | `src/lib/auth/admin/roles.ts`, `src/lib/api-tokens`, the admin nav |
| `messages` | The words for its own error codes | the cart and checkout |
| `ui` | Its parts of core's pages (below), loaded only when a page needs them | `src/components/modules/slots.tsx` |

A module's `ui` can fill these slots:

| Slot | Where it shows |
| --- | --- |
| `ProductPanel` | The product page, under the price |
| `CheckoutFields` | Inside the checkout form. Fields read the form's state with `useCheckoutFields()` (`src/components/checkout/module-fields.tsx`) |
| `MarketOverlay` | Once on every page of a market section, in its own Suspense (the entry age gate) |
| `FooterSlot` | The foot of the footer (the EU common logo) |
| `AdminProductPanel` | A row among the optional extras on the admin product page; its `show(props)` hides it when the shop has the feature off and the product has nothing set |
| `AdminOrderCard` | A card on the admin order page |
| `AdminMarketsCard` | A card on the admin Markets page |
| `pages` | Storefront pages at `/m/<module id>/<path>` (the age-restricted module's `/m/age-restricted`) |

Admin pages of a module section are served by `src/app/admin/(console)/[section]/[[...path]]/page.tsx`, which
checks the section's permission before rendering any of its pages (a page may check a stricter one). Both
catch-all routes look pages up by own keys only (`src/lib/modules/pages.ts`).
`/admin/pharmacy`, `/admin/pharmacy/ingredients` and `/admin/pharmacy/<order id>` are the pharmacy's `""`,
`ingredients` and `:id` pages. Core's own admin screens are static routes, which Next.js matches first.

### Types a module adds to

Core's types have empty interfaces in `src/lib/modules/extensions.ts` that a module fills in from its own
`extensions.ts` (TypeScript declaration merging). For example, the age-restricted module adds `restricted` to a
quote line and `age` to the checkout's arguments. Delete the module and those fields leave core's types with
it, so anything that still used them fails the type check. That is what `pnpm modules:check` relies on.

## Writing a module

1. Make `src/modules/<name>/index.ts` exporting a `ShopModule`, and add it to `src/modules/index.ts`.
2. Keep everything in the folder: rules, components, admin pages, emails, `tables.ts` for its own tables
   (`drizzle.config.ts` reads `src/modules/*/tables.ts`, so `pnpm db:generate` sees them), `extensions.ts`
   for the types it adds. Its tests go in `test/modules/<name>`.
3. A module may import core. Core must never import a module: if core needs something, add the smallest
   hook that answers it to `ShopModule` and ask `shopModules()`.
4. The same rules hold as everywhere else (`CLAUDE.md`): check everything on the server, validate input with
   zod, make admin changes through a `MutationSpec`, read secrets only in `src/lib/security/env.ts` (a module's
   provider choice through `env.providerChoice("<NAME>_PROVIDER")`), and never log or audit personal data in
   clear.
5. Files a module's `index.ts` imports also run in `tsx` scripts (`pnpm product`, `launch:check`), so keep
   React components behind `ui: () => import("./ui")`.
6. Run `pnpm modules:check --test` and `pnpm check`.
