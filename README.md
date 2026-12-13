# Yifshop

**Ship your own shop.** An open-source online shop you own: storefront, checkout, tax, orders, subscriptions and a Shopify-style admin in one Next.js app. Deploy it to your own Vercel account, take payments with your own Stripe account, and change anything by asking Claude.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop&project-name=my-shop&repository-name=my-shop&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22resend%22%2C%22productSlug%22%3A%22resend-email%22%2C%22protocol%22%3A%22messaging%22%7D%2C%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D&env=BETTER_AUTH_URL%2CBETTER_AUTH_SECRET%2CGUEST_TOKEN_SECRET%2CADMIN_ENCRYPTION_KEY%2CNEWSLETTER_SECRET%2CCRON_SECRET%2CSETUP_TOKEN%2CSTRIPE_SECRET_KEY%2CNEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY%2CSTRIPE_WEBHOOK_SECRET%2CEMAIL_FROM&envDescription=Secrets%20for%20the%20shop%3A%20see%20docs%2Fdeploy.md.%20Make%20each%20secret%20with%20openssl%20rand%20-base64%2032.&envLink=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop%2Fblob%2Fmain%2Fdocs%2Fdeploy.md)

Or [give this page to an AI agent](docs/deploy-with-an-agent.md) and let it deploy the shop for you.

MIT licensed. Built with Next.js 16, React 19, Tailwind 4, shadcn/ui, Drizzle, Postgres, Stripe and Better Auth.

## Why

- **You own it.** The shop runs in your Vercel account with your Neon database and your Stripe account. No platform between you and your customers, no transaction fee on top of Stripe's.
- **No apps to rent.** Subscriptions, back-in-stock alerts, sale pricing with the EU 30-day rule, multi-currency markets, pre-orders, purchase orders and shipping labels are all included. On hosted platforms these are often paid add-ons.
- **Built to be changed with Claude.** The repository comes with Claude Code skills for "create my store", "add a product" and "change this or that", and a `CLAUDE.md` that keeps changes the project's way.
- **Updates keep coming.** A GitHub workflow in your copy brings new template releases in as a pull request, keeping your own changes ([docs/updating.md](docs/updating.md)).

## What you get

**Storefront**
- A home page listing your products, or one product as the whole page (a one-page shop).
- Product options like Shopify's: up to three options (Size, Colour, Material) with colour swatches, buttons or dropdowns. Combinations that don't exist are greyed out, the photo follows the colour, and the link keeps the choice.
- Sold-out variants offer "Notify me when it's back".
- Sale prices with dates, and in the EU the "lowest price in the last 30 days" line the Omnibus Directive requires.
- Subscribe & save, pre-order and coming-soon products, personalised fields (a name to engrave, a date).
- Markets for Ireland, the UK, the EU and the US, each with its own currency, prices and tax.

**Checkout and orders**
- On-site card payment with Stripe, discount codes, delivery rates, VAT worked out in the app, optional bank transfer.
- Guest checkout, or accounts with email link, passkey, Google or Apple.
- A short window after paying to fix a typo or cancel. Confirmation, shipping and subscription emails.

**Admin** at `/admin`, laid out like Shopify's
- Products with options and variants, bulk editing, sales, stock per location.
- Orders, fulfilment with partial shipments, packing slips, pick lists and printable shipping labels.
- Returns, refunds, purchase orders, suppliers, stock transfers and a spreadsheet-style stock editor.
- Customers, subscriptions, discounts, newsletter, an exceptions queue and an audit log.
- Staff sign in with an email link and an authenticator app.

**Running it**
- Scheduled jobs retry anything that failed halfway and tidy old data.
- `pnpm launch:check` tells you what's left before you take real money.
- Template pages for terms, privacy, returns and delivery.

## Start your shop

### With Claude Code (recommended)

1. Click **Use this template** on GitHub (or clone the repository) and open the folder in Claude Code.
2. Say **"create my store"**. The `new-shop` skill asks what you sell and where, then sets up the name, products, markets, look and seller details, and gets it running.
3. Carry on in plain words: **"add a product"**, **"put the mug on sale"**, **"change the colours to forest green"**, **"add an FAQ page"**. The `add-product` and `customise-shop` skills know where everything lives.

### By hand

You need Node 20.19 or newer, pnpm, and either Docker or Postgres.

```bash
pnpm install
```

```bash
pnpm db:start
```

```bash
pnpm quickstart
```

```bash
pnpm dev
```

`db:start` runs Postgres in Docker (skip it if Postgres is already running on this machine). `quickstart` creates and fills the database, then offers to make your admin account and prints a sign-in link. The shop is at http://localhost:3000 and the admin at http://localhost:3000/admin.

With no `.env.local` the shop still runs: emails are printed in the terminal and card payment stays off. Copy [.env.example](.env.example) to `.env.local` to add Stripe test keys, then forward webhooks with `stripe listen --forward-to localhost:3000/api/webhooks/stripe`.

To make it your shop, edit [src/shop.config.ts](src/shop.config.ts) (name, markets, seller details), [src/db/seed.ts](src/db/seed.ts) (products) and the colour tokens at the top of [src/app/globals.css](src/app/globals.css).

## Deploy

The **Deploy with Vercel** button copies the repository into your GitHub account, creates a Neon database and Resend email on free plans, and asks for the secrets. The production build applies database migrations. Then open `/admin/setup` on your new site to create the owner account (protect it with `SETUP_TOKEN`), run `pnpm stripe:setup` to connect Stripe's webhook, and work through `pnpm launch:check`.

Step by step: [docs/deploy.md](docs/deploy.md). For an AI agent driving a browser: [docs/deploy-with-an-agent.md](docs/deploy-with-an-agent.md).

## What it costs to run

The software is free. You pay the services it runs on, and you can check their current prices:

- **Vercel**: the free Hobby plan is for personal, non-commercial use, so a business shop belongs on Vercel Pro.
- **Neon** (database) and **Resend** (email) both have free plans that suit a small shop.
- **Stripe** charges its usual card fees. There's no platform fee on top.
- A domain name, if you want your own.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Run the shop locally |
| `pnpm quickstart` | Set up the database and your admin account on a fresh copy |
| `pnpm db:start` / `db:stop` / `db:reset` | Start, stop or wipe the local Postgres in Docker |
| `pnpm check` | Types, lint and tests together |
| `pnpm product add --file product.json` | Add or update a product from a JSON file (see the `add-product` skill) |
| `pnpm admin ...` | Admin accounts and sign-in links; `pnpm admin dev-login` for local use |
| `pnpm stripe:setup` | Create or update the Stripe webhook for your site |
| `pnpm launch:check` | List what must be done before taking real money |
| `pnpm jobs run all` | Run the scheduled jobs by hand |
| `pnpm db:generate` / `db:migrate` | Write and apply database migrations |

## Documentation

- [docs/features.md](docs/features.md): sales and the EU price rule, pre-orders, coming soon, subscriptions, tax and money notes.
- [docs/operations.md](docs/operations.md): fulfilment, returns, stock, purchase orders, shipping labels, scheduled jobs.
- [docs/deploy.md](docs/deploy.md) and [docs/deploy-with-an-agent.md](docs/deploy-with-an-agent.md): going live.
- [docs/updating.md](docs/updating.md): taking new template releases.
- [CLAUDE.md](CLAUDE.md): the rules the code keeps, for people and for Claude.

## Before you take real money

`pnpm launch:check` checks most of this for you.

- A hosted Postgres, the secrets marked REQUIRED in [.env.example](.env.example), Stripe live keys and webhook (`pnpm stripe:setup --live`), and a verified email domain.
- Replace the placeholder exchange rates in `src/lib/checkout/fx.ts` before the UK or US market takes orders, and the bank details in `src/shop.config.ts` if bank transfer is on.
- Have the legal pages checked, then set `legal.reviewed` in `src/shop.config.ts`.
- **Tax**: the code assumes a seller in Ireland registered for Irish VAT. Check [docs/features.md](docs/features.md#tax-and-money-notes) and `src/lib/tax/rates.ts` with your accountant.
- Open checkout (`CHECKOUT_ENABLED=true`) and switch each market on in the admin. Until then visitors see an "opening soon" sign-up.

## How it is built

- Money is whole minor units (cents, pence) plus a currency code, never a decimal number.
- Prices are read from the database per variant and market when they are used. The browser is never trusted with a price.
- An order's status only moves along allowed steps, and the status log, audit log, price history and stock ledger can't be edited.
- Stripe webhooks are processed once each, and anything that fails halfway is retried by a scheduled job.
- Everything specific to one shop sits in a few files, so template updates merge cleanly.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE).
