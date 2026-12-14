# Deploy to Vercel with Neon

This takes a clone of the shop to a live site on Vercel, with a Neon Postgres database and Resend for email. Allow an hour, most of it waiting for Stripe and DNS. An AI agent driving a browser can do the clicking: see [deploy-with-an-agent.md](deploy-with-an-agent.md).

**Vercel's free Hobby plan is for personal, non-commercial use only.** A shop that takes money for a business needs Vercel Pro.

## The one-click way

The **Deploy with Vercel** button in the README copies the template (`jpaosull/yifshop`) into your GitHub account and deploys that copy. If you already have your own copy with changes, use the same link with `jpaosull%2Fyifshop` replaced by your `owner%2Frepo`:

```markdown
[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop&project-name=my-shop&repository-name=my-shop&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22resend%22%2C%22productSlug%22%3A%22resend-email%22%2C%22protocol%22%3A%22messaging%22%7D%2C%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D&env=BETTER_AUTH_URL%2CBETTER_AUTH_SECRET%2CGUEST_TOKEN_SECRET%2CADMIN_ENCRYPTION_KEY%2CNEWSLETTER_SECRET%2CCRON_SECRET%2CSETUP_TOKEN%2CSTRIPE_SECRET_KEY%2CNEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY%2CSTRIPE_WEBHOOK_SECRET%2CEMAIL_FROM%2CNEXT_PUBLIC_TURNSTILE_SITE_KEY%2CTURNSTILE_SECRET_KEY&envDescription=Secrets%20for%20the%20shop%3A%20see%20docs%2Fdeploy.md.%20Make%20each%20secret%20with%20openssl%20rand%20-base64%2032.&envLink=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop%2Fblob%2Fmain%2Fdocs%2Fdeploy.md&demo-title=Yifshop&demo-description=Your%20own%20online%20shop%3A%20storefront%2C%20checkout%2C%20subscriptions%20and%20admin%2C%20on%20your%20own%20Vercel%20account.&demo-url=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop&demo-image=https%3A%2F%2Fraw.githubusercontent.com%2Fjpaosull%2Fyifshop%2Fmain%2Fdocs%2Fimages%2Fstorefront.jpg)
```

It copies the repository into your GitHub, creates a Neon database and a Resend account on their free plans (the `stores` parameter), and asks for the secrets in the `env` parameter. The build then applies the database migrations by itself (`vercel.json`). Things to know:

- Enter a placeholder for `STRIPE_WEBHOOK_SECRET` (for example `whsec_pending`) and replace it in step 6. `pnpm launch:check` fails until it is real.
- Start with Stripe **test** keys if you like; step 6 swaps in live ones.
- No Turnstile keys yet? Enter Cloudflare's always-pass test keys (in `.env.example`) and replace them in step 5. `pnpm launch:check` fails until they are real.
- The button is untested until it has been used once with a real repository.

If you would rather click through by hand, do steps 1 to 4 yourself.

## 1. Database (Neon)

1. In the Vercel project, Storage, add **Neon** (free plan). It sets `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED`, and the shop reads those names (`POSTGRES_URL` and `POSTGRES_URL_NON_POOLING` also work). Not on Vercel? Create a Neon project and set `DATABASE_URL` yourself.
2. From your machine, pull the variables and create the tables and starting products once:

```bash
vercel env pull .env.production.local --environment=production
```

```bash
set -a; source .env.production.local; set +a
pnpm db:migrate
pnpm db:seed
```

`pnpm db:migrate` uses the unpooled URL. Every later production deploy migrates by itself; previews never touch the database. **Seed once**: seeding writes the seed file's products over edits made in the admin. Edit `src/db/seed.ts` before this so your own products go in.

## 2. Environment variables

Every value marked REQUIRED in [.env.example](../.env.example), in Vercel under Settings, Environment Variables, for Production:

| Variable | Value |
| --- | --- |
| `BETTER_AUTH_URL` | The public address, `https://myshop.example`, no trailing slash |
| `BETTER_AUTH_SECRET`, `GUEST_TOKEN_SECRET`, `ADMIN_ENCRYPTION_KEY`, `NEWSLETTER_SECRET` | Four different values, each from `openssl rand -base64 32`. Never reuse or lose them: changing `NEWSLETTER_SECRET` breaks unsubscribe links already sent |
| `CRON_SECRET` | A fifth value from `openssl rand -base64 32` (16 characters at least). Vercel Cron sends it with every scheduled job; without it the job routes refuse every call. See [Scheduled jobs](#scheduled-jobs) |
| `SETUP_TOKEN` | Recommended: one more value from `openssl rand -base64 32`. `/admin/setup` (step 7) then asks for it, so only you can create the first owner |
| `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET` | Step 6. The publishable key is read at build time: redeploy after changing it |
| `RESEND_API_KEY`, `EMAIL_FROM` | Step 3 |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Step 5. Without them checkout, sign-in and sign-up forms refuse everything in production |
| `CHECKOUT_ENABLED` | `true` on launch day (step 8) |

Optional: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_URL` for photo uploads in the admin, see [Photo storage](#photo-storage-cloudflare-r2).

## 3. Email (Resend)

The shop sends through **Resend** (`RESEND_API_KEY`, `EMAIL_FROM`). Without a key emails are only printed in the server log.

1. Add Resend from Vercel's Storage tab (or make a key at resend.com).
2. Add your sending domain in Resend and the DNS records it shows (SPF, DKIM) where your domain is managed. Wait for it to say Verified.
3. Set `EMAIL_FROM` to `My Shop <orders@myshop.example>` on that domain. Resend refuses other senders.

## 4. Domain

Vercel project, Settings, Domains: add `myshop.example`, and add the DNS record Vercel shows. Set `BETTER_AUTH_URL` to that address, `url` in `src/shop.config.ts`, and redeploy. Passkeys and sign-in cookies are tied to the host, so decide the domain before customers sign up.

## 5. Bot protection

Three layers, all included in plans you already have. Do them before `CHECKOUT_ENABLED=true`.

**Cloudflare Turnstile (required).** An invisible check, instead of a CAPTCHA, on checkout, sign-in, the newsletter, the waiting lists and back-in-stock alerts. In production those forms refuse every request until it is set up, so a shop can't go live with it quietly off. Turnstile is free and doesn't need your domain on Cloudflare.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com), open Turnstile and Add widget.
2. Hostnames: your shop's domain (`myshop.example`) and, until the domain is live, the project's `*.vercel.app` address. Widget mode: Managed.
3. Put the site key in `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and the secret key in `TURNSTILE_SECRET_KEY` in Vercel for Production, and redeploy (the site key is read at build time).
4. For Preview deployments use Cloudflare's always-pass test keys (in `.env.example`), so previews work on any address. `pnpm launch:check` fails if Production still has them.

**Stripe Radar (card testing and fraud).** Bots try stolen card numbers on small orders, and every decline costs you a fee and harms your standing with Stripe. Radar comes with every Stripe account:

1. Stripe Dashboard, Radar, Rules.
2. Turn on the built-in rules that **block a payment if the CVC check fails** and **if the postcode check fails**, and keep **request 3D Secure when Radar recommends it** on.
3. Look at Radar's Reviews list now and then. Stripe also blocks card-testing patterns by itself; the shop's own limit on Pay attempts per visitor adds to that.

**Vercel Firewall (floods and bad bots).** In the Vercel project, Firewall:

1. First add a custom rule that **bypasses** the firewall for requests whose path starts with `/api/webhooks/` or `/api/internal/cron/`: Stripe and Vercel Cron are not browsers and can't answer a challenge. Then Bot Management, **Bot Protection**: start on Log for a day, then Challenge, and check that Stripe's webhook deliveries still succeed (Stripe Dashboard, Developers, Webhooks).
2. **AI Bots**: your choice. Blocking keeps AI crawlers out; allowing them lets AI search tools find and recommend your products.
3. On Pro, add a **rate limit rule**, for example 60 requests a minute per IP address on `/api/` and `/sign-in`, on top of the shop's own limits.
4. Attack Challenge Mode is the switch for when you are under attack; leave it off otherwise.

**Leave Cloudflare's proxy off in front of Vercel.** Use Cloudflare for DNS only (the grey cloud), or not at all. With the orange-cloud proxy, every visitor seems to come from Cloudflare's addresses, so the shop's per-visitor limits stop working, and Vercel advises against it.

## 6. Stripe live

1. Activate your Stripe account (business details, bank account). Stripe has to approve it; this can take days.
2. Put the **live** secret and publishable keys in Vercel and redeploy.
3. Register the webhook for every event the shop handles. This needs the key and the public address; it refuses a live key without `--live`:

```bash
STRIPE_SECRET_KEY=sk_live_... pnpm stripe:setup --url https://myshop.example --live
```

(`--dry-run` shows the plan without calling Stripe.) It prints `STRIPE_WEBHOOK_SECRET=whsec_...` once: store it in Vercel and redeploy. If any product offers subscriptions, also turn on Smart Retries in Stripe's Billing settings.

The same command registers the shop's domain for Apple Pay, Google Pay and Link (see "Payment methods" below). Running it again changes only what differs.

## Payment methods

`paymentMethods` in `src/shop.config.ts` picks what checkout offers:

- `"cards"` (the default): cards, plus Apple Pay, Google Pay and Link, which are card payments and confirm at once. Nothing leaves the shop's page and nothing is still being confirmed days later.
- `"all"`: every way to pay you turn on in Stripe. Stripe picks the ones that suit the customer's country, currency and amount.

- **Turn methods on** (with `"all"`) in the Stripe Dashboard: Settings, Payment methods. Cards, Apple Pay, Google Pay and Link are usually on already. Klarna, iDEAL, Bancontact, EPS, SEPA Direct Debit and others are one switch each (some ask for details first). Nothing changes in the shop's code.
- **While a payment is still being confirmed** (a bank debit), the cart can't be paid another way (card, offline, the age-checked checkout), and the visitor gets a fresh cart for anything else they add: the order is made from what they paid for. If the same cart still ends up paid twice, the second order is written (the money was taken) and a `duplicate_payment` exception asks staff to refund it.
- **A delivery or collection date and a slow payment**: a bank debit can clear after the chosen day, or inside its notice. The order is still written, with a `due_date_passed` exception so someone contacts the customer. If your shop takes dated orders, `"cards"` avoids this.
- **Methods that leave the shop** (a bank's page, Klarna) bring the customer back to the order confirmation page, which handles every outcome: paid (the order is shown), still confirming (bank debits can take a few days: the customer is told, and gets the confirmation email when it clears), and not paid or cancelled (back to checkout, cart kept, nothing charged). The webhook makes the order once, whichever comes first; the `payments` job catches anything a missed webhook left behind. A cart can't be paid twice while a payment is still being confirmed.
- **Subscriptions** only offer methods Stripe can charge again for renewals: cards, Apple Pay, Google Pay, Link and SEPA Direct Debit (iDEAL and Bancontact are saved as SEPA Direct Debit). Pay-later methods such as Klarna, and EPS, are hidden for a cart with a subscription.
- **Apple Pay** shows only on a registered domain served over HTTPS. `pnpm stripe:setup --url https://myshop.example` registers it (run it again with `https://www.myshop.example` if you use www too). Stripe handles Apple's merchant validation: there is no Apple file to host. Registering in live mode registers the domain in test mode as well.
- **Express buttons** (Apple Pay, Google Pay, Link above "Go to checkout", one tap with the wallet's address) are off by default. Turn them on with `expressCheckout: { cart: true }` in `src/shop.config.ts`; `product: true` adds them under "Add to cart" to buy that item alone. They are hidden for carts that need the full checkout: age-restricted items, medicines, subscriptions, a delivery date the customer must choose, or a UK order over £135. Express orders are delivered (not collected), with no gift options. The server prices every address the wallet sends and refuses to charge if the total changed.
- **Test mode**: with test keys, use Stripe's test cards and the test pages of redirect methods (they offer "Authorize" and "Fail"). Apple Pay and Google Pay need HTTPS and a registered domain even in test mode, so test them on a preview deployment or through a tunnel such as ngrok, not on `localhost`.

## 7. The first admin

Open `https://myshop.example/admin/setup` straight after the first deploy. While the shop has no admin, that page creates the owner: enter your name and email, open the sign-in link it emails you, and scan the QR code with an authenticator app. Once an owner exists the page is gone for good.

Set `SETUP_TOKEN` (step 2) so a stranger can't get there first: the page then asks for it, or open `/admin/setup?token=<SETUP_TOKEN>`.

From a terminal instead, `pnpm admin` talks to the database in your environment, so point it at production deliberately:

```bash
set -a; source .env.production.local; set +a
pnpm admin create-owner --email you@myshop.example --name "Your Name"
pnpm admin sign-in-link --email you@myshop.example --base https://myshop.example
```

`dev-login` refuses to run against production, by design. Delete `.env.production.local` afterwards.

## 8. Launch check

```bash
pnpm launch:check --env-file .env.production.local
```

It lists what is still a placeholder: exchange rates in `src/lib/checkout/fx.ts`, the IBAN if offline payment is on, seller details and support email, the legal pages' template notice (have them checked, then set `legal.reviewed`), missing secrets and Stripe in test mode. Fix everything it fails on, then set `CHECKOUT_ENABLED=true`, redeploy, and switch each market on in the admin under Markets. Place a real small order and refund it.

## Photo storage (Cloudflare R2)

The admin's Photos card uploads product photos to a **Cloudflare R2** bucket. Vercel's own disk is read-only, so without R2 a live shop can only add photos by URL (`pnpm launch:check` warns about it). R2 has a free tier (10 GB stored, no charge for people viewing the photos), which is plenty for a shop's photos. Each upload is checked on the server (JPEG, PNG, WebP or AVIF only), has its location and camera details removed, is shrunk to 2000 pixels on its longest side and saved as WebP. Photos removed from a product are deleted from the bucket a week later by the daily `cleanup` job.

1. **Account.** Sign up at [dash.cloudflare.com](https://dash.cloudflare.com) (the same account as Turnstile, step 5) and open **R2 Object Storage**. R2 asks for a payment method even on the free tier.
2. **Bucket.** Create bucket: a name such as `myshop-photos`, location Automatic. Note the name for `R2_BUCKET`.
3. **Public address**, so shoppers' browsers can load the photos. In the bucket, Settings, Public access:
   - **Custom domain (recommended)**: Connect Domain, for example `images.myshop.example`. Your domain must be on Cloudflare DNS (adding it there is free; keep the shop's own records on the grey cloud, as in step 5). Cloudflare then caches the photos close to your customers.
   - **Or the r2.dev address**: Allow Access under R2.dev subdomain. It works straight away but is rate-limited and not cached, so Cloudflare advises it for testing only.

   That `https://` address, with no trailing slash, is `R2_PUBLIC_URL`.
4. **API token.** R2 overview, **Manage API tokens**, Create API token (an account API token): permission **Object Read & Write**, applied to **this bucket only**, no expiry or one you will remember to renew. Create it and copy the **Access Key ID** (`R2_ACCESS_KEY_ID`) and **Secret Access Key** (`R2_SECRET_ACCESS_KEY`); the secret is shown once. Your **Account ID** (`R2_ACCOUNT_ID`, 32 characters) is on the R2 overview page.
5. **Vercel.** Settings, Environment Variables, for Production (and Preview if you want uploads there too): the five values `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_URL`.
6. **Redeploy.** `R2_PUBLIC_URL` is read at build time as well: it allows the address in the Content-Security-Policy and lets `next/image` resize the photos for each screen. Then open a product in the admin, upload a photo, save, and check it shows on the product page.

**Another S3-compatible store** (AWS S3, Backblaze B2, MinIO) works the same way: set `R2_ENDPOINT` to its S3 address (for example `https://s3.eu-west-1.amazonaws.com`) instead of `R2_ACCOUNT_ID`, with that store's keys, bucket and public address. Only R2 is described step by step here.

## Address lookup (Google)

Optional, off by default. With it on, checkout shows **Find your address** above the address fields: the customer types the start of their address or postcode, picks a match, and the street, town, county or state, postcode and country fill in (they stay editable, and "enter it yourself" is always there).

How it works, and why it is safe to turn on:

- **The server does the lookups.** The browser only calls the shop's own `/api/address/autocomplete` and `/api/address/details`; the server calls Google's **Places API (New)** with a server key. No Google script loads in the browser, so the checkout's Content-Security-Policy is unchanged, and the key never reaches a customer.
- **Limited.** Only a visitor with a cart can look up, from 3 characters, only in the market's countries (the country picked on the form, in the EU market), with a rate limit per cart and per IP and a **daily cap for the whole shop** (`ADDRESS_LOOKUP_DAILY_LIMIT`, default 2000 lookups a day) as a cost guard. Each list of matches and each picked address counts as one. Past a limit, or if Google is slow (over 2.5 seconds) or down, the customer simply types the address in.
- **Billed per address, not per keystroke.** Each typing session gets a random session token that goes with every match request and the final details request, so Google bills it as one session. The browser waits 250 ms after typing stops before asking, and details ask only for the address components.
- **Privacy.** What the customer types is sent to Google, and is never logged or stored by the shop. The privacy page template says so on its own when the lookup is on; mention it in your own privacy notice if you've replaced it.

Per country: Ireland fills the Eircode as the postcode and the county; the UK the post town and postcode (no county); the US the two-letter state and the 5-digit ZIP; EU countries the street and number in the local order (and the province for Italy and Spain).

**Setting it up:**

1. In the [Google Cloud console](https://console.cloud.google.com), create a project (or pick one) and attach a billing account. Google Maps Platform has a monthly free allowance; check the current Places API pricing and set a budget alert under Billing.
2. APIs & Services, Library: enable **Places API (New)** (not the legacy "Places API").
3. APIs & Services, Credentials, Create credentials, API key. Edit it: under **API restrictions** choose "Restrict key" and tick only **Places API (New)**. Under Application restrictions leave **None**: this is a server key, called from your server, so a website (referrer) restriction would block it. Never put it in a `NEXT_PUBLIC_` variable.
4. Optionally, under Places API (New), Quotas, lower the requests per day as a second cost guard.
5. Vercel: Settings, Environment Variables, Production: `GOOGLE_PLACES_API_KEY` (setting it turns the lookup on; `ADDRESS_LOOKUP_PROVIDER=none` turns it off again without removing the key), and `ADDRESS_LOOKUP_DAILY_LIMIT` if 2000 a day doesn't suit you. Redeploy, open checkout with something in the cart and type an address.

Locally, `ADDRESS_LOOKUP_PROVIDER=fake` in `.env.local` offers a handful of made-up addresses (try "main" or "high"), so you can try the form without a key. It is refused in production, and `pnpm launch:check` fails on it; it warns when `ADDRESS_LOOKUP_PROVIDER=google` has no key.

## Scheduled jobs

`vercel.json` lists six cron jobs (`crons`): they retry Stripe events and payments that never became orders, release orders whose change window is over, restart subscriptions that never started, send back-in-stock emails, and delete expired sign-in tokens, carts and the like. What each does is in [operations.md](operations.md#scheduled-jobs). They need `CRON_SECRET` (step 2): Vercel sends it as `Authorization: Bearer ...` to `/api/internal/cron/<job>`, and a call without it is refused. Check Settings, Cron Jobs in the Vercel project after the first deploy: all six should be listed, and "Run" on one should answer 200.

**On Hobby, each runs once a day** (Hobby allows nothing more frequent, and Vercel may start a job any time within its hour). Nothing depends on that: the webhook and the confirmation page still make orders at once, and subscriptions start right after the order; the jobs are the safety net, so a missed payment waits up to a day for it. **On Pro, run the first four more often** by changing the `schedule` of those entries in `vercel.json`, for example:

```json
{ "path": "/api/internal/cron/webhooks", "schedule": "*/10 * * * *" },
{ "path": "/api/internal/cron/payments", "schedule": "*/10 * * * *" },
{ "path": "/api/internal/cron/orders", "schedule": "*/10 * * * *" },
{ "path": "/api/internal/cron/subscriptions", "schedule": "*/10 * * * *" }
```

Leave `cleanup` daily. A run that overlaps another of the same job is skipped, so a short interval is safe.

Not on Vercel, or want it more often on Hobby? Run `pnpm jobs run all` from the host's own cron (it reads `DATABASE_URL` and `STRIPE_SECRET_KEY` from the environment or `.env.local`), or call the route with `curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://myshop.example/api/internal/cron/all`. `pnpm jobs run orders` and the others work locally too.
