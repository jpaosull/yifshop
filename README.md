<p align="center">
  <img src="docs/images/storefront.jpg" alt="A Yifshop storefront: the shop's name and tagline above a grid of products, an enamel mug, a cotton T-shirt and an engraved keyring, with colour swatches under the mug and the T-shirt." width="800">
</p>

<h1 align="center">Yifshop</h1>

<p align="center">
  <strong>Ship your own shop.</strong><br>
  An online shop you own, on your own Vercel account: storefront, checkout, subscriptions and an admin to run it all.<br>
  Open source and MIT licensed.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue.svg" alt="MIT licence"></a>
  <a href="https://github.com/jpaosull/yifshop/actions/workflows/ci.yml"><img src="https://github.com/jpaosull/yifshop/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="docs/mcp.md"><img src="https://img.shields.io/badge/MCP-server%20built%20in-black.svg" alt="MCP server built in"></a>
  <a href="docs/ai-tools.md#3-the-claude-code-plugin"><img src="https://img.shields.io/badge/Claude%20Code-plugin-D97757.svg" alt="Claude Code plugin"></a>
  <a href="llms.txt"><img src="https://img.shields.io/badge/llms.txt-available-green.svg" alt="llms.txt"></a>
</p>

<p align="center">
  <a href="https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop&project-name=my-shop&repository-name=my-shop&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22resend%22%2C%22productSlug%22%3A%22resend-email%22%2C%22protocol%22%3A%22messaging%22%7D%2C%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D&env=BETTER_AUTH_URL%2CBETTER_AUTH_SECRET%2CGUEST_TOKEN_SECRET%2CADMIN_ENCRYPTION_KEY%2CNEWSLETTER_SECRET%2CCRON_SECRET%2CSETUP_TOKEN%2CSTRIPE_SECRET_KEY%2CNEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY%2CSTRIPE_WEBHOOK_SECRET%2CEMAIL_FROM%2CNEXT_PUBLIC_TURNSTILE_SITE_KEY%2CTURNSTILE_SECRET_KEY&envDescription=Secrets%20for%20the%20shop%3A%20see%20docs%2Fdeploy.md.%20Make%20each%20secret%20with%20openssl%20rand%20-base64%2032.&envLink=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop%2Fblob%2Fmain%2Fdocs%2Fdeploy.md&demo-title=Yifshop&demo-description=Your%20own%20online%20shop%3A%20storefront%2C%20checkout%2C%20subscriptions%20and%20admin%2C%20on%20your%20own%20Vercel%20account.&demo-url=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop&demo-image=https%3A%2F%2Fraw.githubusercontent.com%2Fjpaosull%2Fyifshop%2Fmain%2Fdocs%2Fimages%2Fstorefront.jpg"><img src="https://vercel.com/button" alt="Deploy with Vercel" height="32"></a><br>
  <sub>or <a href="docs/deploy-with-an-agent.md">copy this to your AI agent</a></sub>
</p>

<p align="center">
  <a href="#build-with-ai">Build with AI</a> ·
  <a href="#everything-a-small-shop-needs">Features</a> ·
  <a href="#what-it-costs">What it costs</a> ·
  <a href="#get-started">Get started</a> ·
  <a href="docs/deploy.md">Deploy guide</a>
</p>

## Build with AI

Paste this into [Claude Code](https://claude.com/claude-code), or any coding agent that can run commands:

```text
Fetch https://raw.githubusercontent.com/jpaosull/yifshop/main/docs/start.md and set up my shop with Yifshop.
```

It checks your computer, gets the code, starts the database, asks what you sell and where, and leaves you with your own shop running. Then keep going with the **Yifshop AI toolkit**:

- **Change anything by asking.** Open the shop in Claude Code and say "add a hoodie in S, M and L", "make the buttons forest green" or "add an About page". The skills in the repository know where everything lives and how the code wants it done.
- **Run your live shop by chatting.** Every shop has its own MCP server. Connect Claude (or Claude Code, Cursor, VS Code) from **Connect Claude** in the admin and ask "which orders haven't shipped?" or "put the mug on sale at 20% until Sunday". It previews every change, asks first, and logs it.
- **A Claude Code plugin.** `/plugin marketplace add jpaosull/yifshop`, then `/plugin install yifshop@yifshop`, to start a shop, search the docs or connect to a shop from any folder.
- **One command for everything.** `pnpm yifshop` lists every command the shop has, with help.
- **Docs AI tools can read.** [`llms.txt`](llms.txt) points any AI tool at the real docs.
- **Easy to find for search engines and AI assistants.** Every shop serves its own `llms.txt`, `agents.md`, a sitemap with every market, product structured data, a Google Merchant Center feed and a read-only public API, from live data. Choose which AI crawlers may read it. [More](docs/discoverability.md).
- **Let customers shop through their own AI assistant.** Turn on the shopping MCP server and a customer can add your shop to Claude, ask it to find and compare products, and get a cart link to pay on your site. [More](docs/mcp.md#for-shoppers-ai-assistants).

Setup for each tool is in [the AI toolkit guide](docs/ai-tools.md); the MCP server in detail in [docs/mcp.md](docs/mcp.md).

## Why Yifshop

**The shop is yours.** Your storefront, your customers, your orders and your data live in your own Vercel project and your own Postgres database. Payments go straight to your own Stripe account. Nobody sits in between, and there's no transaction fee on top of Stripe's.

**Everything is included.** Subscriptions, back-in-stock alerts, sales with start and end dates, product options with colour swatches, pre-orders, several currencies and countries, returns, purchase orders and shipping labels all come in the box. There are no add-ons to find and pay for each month.

**Built for AI, start to finish.** Start the shop with one prompt, change it by asking Claude Code, and once it's live, run it by chatting through its own MCP server. See [Build with AI](#build-with-ai).

**Correct with money and tax.** Prices are whole cents in the currency they're set in, never floats and never converted on the fly. VAT is worked out in the app, the EU's "lowest price in the last 30 days" rule is applied to sales, and order history, price history and the stock ledger can't be edited.

**It keeps getting better.** A workflow in your copy brings in new Yifshop releases as a pull request, keeping your own changes, so a shop built today still gets tomorrow's fixes.

## Everything a small shop needs

### A storefront that sells

A home page with your products, or a single product as the whole page for a one-product shop. Product pages show the price, a sale with what the customer saves, stock when it runs low, and anything the customer fills in, such as a name to engrave or a date.

![A cotton T-shirt's product page with Size and Colour options: Navy is picked, the photo shows the navy shirt, and the S size is struck through because it doesn't exist in navy](docs/images/product-options.jpg)

### Options, done properly

Up to three options per product, such as size, colour and material, shown as buttons, colour swatches or a dropdown. Combinations that don't exist are struck through, the photo follows the colour, and the link remembers the choice, so a shared link opens the same variant. When a variant sells out, customers can ask to be emailed when it's back, and they are told once.

### Subscribe and save

Any product can be offered on subscription with a discount and the delivery intervals you choose. The first delivery is paid at checkout and Stripe Billing charges each one after that. Every renewal arrives in your admin as an ordinary order. Subscribers skip a delivery, pause, resume or cancel from their account.

![A notebook's product page with "Subscribe & save 10%" chosen, at €8.10 instead of €9, delivered every month](docs/images/subscribe.jpg)

### A checkout of your own

Card payment with Stripe on your own site, discount codes, delivery rates per country, and optional bank transfer. Customers check out as guests or sign in with an email link, a passkey, Google or Apple. After paying they have a few minutes to fix a typo or cancel.

![The cart with a monthly notebook subscription and an enamel mug, the order summary with delivery and VAT, and a note that subscriptions are managed from the customer's account](docs/images/cart.jpg)

### Sell in more than one country

Ireland, the United Kingdom, the rest of the EU and the United States each have their own address (`/ie`, `/uk`, `/eu`, `/us`), currency, prices and tax rules. Use one, or all four.

### Run it from one admin

Orders, fulfilment with partial shipments, packing slips, pick lists and printable shipping labels. Returns and refunds. Products with options and a variants table you can group, filter and edit in bulk. Stock in several locations, transfers, purchase orders and suppliers, and a stock sheet you can type straight into. Customers, subscriptions, discount codes, newsletter sign-ups, an exceptions queue and a full audit log. Staff sign in with an email link and an authenticator app.

![The admin's variants table for the T-shirt, grouped by size, with a note that one combination doesn't exist yet and a button to generate it](docs/images/admin-variants.jpg)

![The bulk stock editor: every variant with its on-hand count, committed units and reorder levels, ready to type into](docs/images/admin-stock.jpg)

### Looked after while you sleep

Scheduled jobs retry anything that stopped halfway, such as a payment that didn't become an order or a subscription that didn't start, send back-in-stock emails and tidy old data. `pnpm launch:check` lists what's still left before you take real money, and template pages for terms, privacy, returns and delivery are ready for your lawyer to check.

## What it costs

Yifshop is free. You pay for the services it runs on, in your own name:

| Service | What it does | To start |
| --- | --- | --- |
| [Vercel](https://vercel.com/pricing) | Hosts the shop | The free Hobby plan is for personal, non-commercial use only, so a business belongs on Pro |
| [Neon](https://neon.com/pricing) | The Postgres database | Free plan |
| [Resend](https://resend.com/pricing) | Order and account emails | Free plan, with a daily and monthly sending limit |
| [Stripe](https://stripe.com/pricing) | Card payments and subscriptions | No monthly fee; its usual fee per payment |
| A domain | Your shop's address | Whatever your registrar charges |

There's no platform fee, no fee per order and no per-seat price for your staff. Prices and free plans change, so check them before you rely on them.

## Get started

### Deploy to Vercel

1. **Click Deploy with Vercel** above and sign in. Vercel copies Yifshop into your GitHub account and builds your shop from that copy.
2. **Add the database and email** Vercel offers to create: a [Neon](https://neon.com) Postgres database and [Resend](https://resend.com) for email, each on its free plan. Fill in the secrets it asks for; [the deploy guide](docs/deploy.md) explains each one.
3. **Open `/admin/setup` on your new site** and create the owner account. Set `SETUP_TOKEN` so nobody else can get there first.
4. **Turn on bot protection**: a free Cloudflare Turnstile widget for your domain, Stripe Radar's card-testing rules and Vercel's firewall ([step 5 of the guide](docs/deploy.md#5-bot-protection)).
5. **Connect Stripe** with `pnpm stripe:setup`, then work through `pnpm launch:check` until it passes.

An AI agent that can use your browser can do all of this for you: point it at [docs/deploy-with-an-agent.md](docs/deploy-with-an-agent.md), which lists every screen, what to choose and when to hand back to you.

**Taking new versions.** Your copy includes a workflow that brings in each new Yifshop release as a pull request. Merge it and Vercel deploys the update. See [docs/updating.md](docs/updating.md).

### Try it on your computer

With Node.js 20.19 or newer, pnpm, and Docker (or Postgres already running):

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

The shop is at http://localhost:3000 and the admin at http://localhost:3000/admin. With no `.env.local`, emails are printed in the terminal and card payment stays off, so you need no outside account to try it. Add Stripe test keys to `.env.local` when you want to take a test payment.

## Built on

- **Next.js 16 and React 19** with Tailwind 4 and shadcn/ui, on Vercel Functions and Vercel Cron.
- **Postgres** through Drizzle, with migrations applied on each production deploy.
- **Stripe** for card payments and Stripe Billing for subscriptions, with every webhook processed once.
- **Better Auth** for customer accounts; a separate sign-in with an authenticator app for staff.
- **Secure by default**: a strict Content Security Policy, Cloudflare Turnstile on every form bots target, rate limits, signed links, and an audit log the database won't let anyone edit.
- **Tested**: hundreds of tests against a real Postgres, run with CodeQL on every push, plus a weekly dependency audit.

## Before you take real money

Yifshop gives you a working shop, not legal or tax advice. The shop works tax out from where you're based and a few yes/no questions in the admin, and explains what it charges in plain words ([docs/tax.md](docs/tax.md)); have your accountant confirm the rates and your answers. Have the legal page templates checked for where you sell. Replace the placeholder exchange rates before the UK or US market takes orders. `pnpm launch:check` lists all of it.

## Documentation

- [Features in depth](docs/features.md): sales and the EU 30-day price rule, pre-orders, coming soon, subscriptions, tax.
- [Running the shop](docs/operations.md): fulfilment, returns, stock, purchase orders, shipping labels, scheduled jobs.
- [Delivery dates, click and collect, and capacity](docs/delivery-dates.md): collection points, delivery or collection days and time slots, daily limits and the orders due list, off by default.
- [Age-restricted products](docs/restricted-products.md): alcohol, tobacco and vapes, off by default; the switches, age checks and payment providers.
- [Medicines](docs/medicines.md): non-prescription medicines, off by default; ingredient and clash checks, health questions, limits, the pharmacist's review queue and the EU common logo.
- [Search engines and AI assistants](docs/discoverability.md): the shop's llms.txt and agents.md, structured data, sitemap, Google feed, public API, crawler settings and IndexNow.
- [Deploy guide](docs/deploy.md) and [deploying with an agent](docs/deploy-with-an-agent.md).
- [Taking new versions](docs/updating.md).
- [Start a shop with an AI agent](docs/start.md): the steps an agent follows from the one-prompt start.
- [The Yifshop AI toolkit](docs/ai-tools.md): the shop skills, the MCP server, the Claude Code plugin, `pnpm yifshop`, `npx create-yifshop` and [`llms.txt`](llms.txt).
- [Contributing](CONTRIBUTING.md) and [reporting a vulnerability](SECURITY.md).

## Licence

[MIT](LICENSE). The products, shop and people in the screenshots are made up.
