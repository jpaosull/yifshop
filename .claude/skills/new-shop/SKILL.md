---
name: new-shop
description: Turn this Yifshop template into the user's own shop (name, products, markets, look, seller details) and get it running locally. Use when the user says "create my store", "set up my shop", "make this my shop", or has just cloned or used this template and wants to start.
---

# Make this template the user's shop

The user has cloned this repository or used GitHub's "Use this template" button. The folder you are in is their shop. Work in place: do not copy it anywhere.

The template is a complete shop: storefront, cart, checkout, tax, orders, customer accounts and an admin. Do not rebuild any of it. Read `README.md` and `CLAUDE.md` first: they describe the layout and the rules the code keeps.

## 1. Find out what the shop is

Ask only for what the user has not already said, in one message:

- The shop's name.
- What it sells: each product's name, price, any choices (size, colour), and anything the customer must type or pick (a name, a date, a message). Photos if they have them.
- One product as the whole home page (a one-page shop), or a list of products.
- Which markets it sells in: Ireland (`ie`), the UK (`uk`), the rest of the EU (`eu`), the US (`us`).
- Who the seller is (legal name, address, VAT number if any) and a support email.

Defaults when they don't say: Ireland only, card payment only, a 30 minute change window, the template's colours. Put placeholder seller details in and mark them clearly for the user to replace. Don't ask about colours, tax or Stripe up front: do the rest first.

## 2. Make it this shop

Change only these places. Everything else reads from them. The `customise-shop` skill has the full lookup table.

1. **`src/shop.config.ts`**: `id` (lower-case letters, digits, dashes; it names the cookies and the local database), `name`, `url`, `tagline`, `description`, `orderPrefix`, `supportEmail`, `markets` (default first), `seller`, `timeZone`, `holdMinutes`, `returnWindowDays`, `home` (`"catalogue"` or `{ product: "<slug>" }`), `offlinePayment`, `legal`, `footerLinks`. Also set `name` in `package.json` to the shop id.
2. **`src/db/seed.ts`**: replace `PRODUCTS` with the real ones, and set `SHIPPING` (one rate per market) and `SUPPLIER` (or empty its `items`). The `add-product` skill covers each kind of product: options, personalised fields, pre-order, coming soon, sales, subscriptions.
3. **`public/products/`**: the product photos. Remove the sample SVGs once nothing in the seed uses them.
4. **Look**: the theme tokens on `:root` in `src/app/globals.css`, the same colours in `BRAND` in `src/app/_brand/site.ts`, the font in `src/app/layout.tsx`, and the logo in `src/app/_brand/logo.tsx` and `src/app/_brand/mark.tsx` if they have one. Keep the token names; change their values.
5. **Tax** (`docs/tax.md`): set `seller.country` in `src/shop.config.ts` to the country the business is run from, and give each product that isn't taxed at the standard rate its `taxClass` (`books`, `food`, `childrens_clothing`). Ask the owner, in these words, whether the business is registered for VAT (and its VAT number), whether it has joined the EU One Stop Shop, and whether it has a UK VAT number; they answer the same questions in the admin under Settings, Tax once it runs. Never guess an answer or a rate. Say clearly that the rates need their accountant's check before launch, and that a business based outside the EU and the UK, or a market beyond the four built in, needs more work first.

Do not hard-code the shop's name or details anywhere else; read them from `shop`. A page the template lacks (about, FAQ) goes under `src/app/[market]/` and is linked from `footerLinks`.

## 3. Run it and check it

They need Node (see `.nvmrc`), pnpm and Postgres. If they have no Postgres, `docker compose up -d` starts one that matches the default database URL (see `compose.yml`).

```bash
pnpm install
```

```bash
pnpm quickstart
```

`pnpm quickstart` migrates and seeds the database and creates the first admin. Write `pnpm quickstart`, not `pnpm setup`: `pnpm setup` is a built-in pnpm command and does not run the script. If the script is missing or fails, do it by hand: `pnpm db:setup`, then `pnpm admin create-owner --email ... --name ...` and `pnpm admin sign-in-link --email ... --base http://localhost:3000`.

```bash
pnpm check
```

`pnpm check` must pass. Tests that name the template's sample products (`engraved-keyring`, `enamel-mug`, `notebook`, `travel-flask`, `leather-cover`, and `TEST_SLUG` / `TEST_SKU` in `test/support/db.ts`) need updating when those products leave the seed. Keep the tests; change the fixtures to the new products.

Then run `pnpm dev` and look at the shop: the home page, a product, add to cart, the cart and checkout in each market, on a phone-sized screen too. Sign in to `/admin` with the link and check the catalogue and an order.

## 4. Hand over

Tell the user what is done, then what is left before launch. The full list is in `README.md` under "Before you take real money". In short:

- A hosted Postgres database, migrated and seeded once.
- The secrets marked REQUIRED in `.env.example`, set in the host's secret store.
- Stripe live keys and the webhook endpoint with the events the README lists.
- A Resend key and a verified sending domain in `EMAIL_FROM`.
- `CHECKOUT_ENABLED=true`, and each market switched on in `/admin/markets`.
- The legal pages checked and `legal.reviewed` set to true in `src/shop.config.ts`.
- Tax rates and the exchange-rate placeholders in `src/lib/checkout/fx.ts` confirmed with an accountant.

Do not enter live keys, create accounts or sign up for services for them.
