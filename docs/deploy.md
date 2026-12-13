# Deploy to Vercel with Neon

This takes a clone of the shop to a live site on Vercel, with a Neon Postgres database and Resend for email. Allow an hour, most of it waiting for Stripe and DNS. An AI agent driving a browser can do the clicking: see [deploy-with-an-agent.md](deploy-with-an-agent.md).

**Vercel's free Hobby plan is for personal, non-commercial use only.** A shop that takes money for a business needs Vercel Pro.

## The one-click way

The **Deploy with Vercel** button in the README copies the template (`jpaosull/yifshop`) into your GitHub account and deploys that copy. If you already have your own copy with changes, use the same link with `jpaosull%2Fyifshop` replaced by your `owner%2Frepo`:

```markdown
[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop&project-name=my-shop&repository-name=my-shop&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22resend%22%2C%22productSlug%22%3A%22resend-email%22%2C%22protocol%22%3A%22messaging%22%7D%2C%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D&env=BETTER_AUTH_URL%2CBETTER_AUTH_SECRET%2CGUEST_TOKEN_SECRET%2CADMIN_ENCRYPTION_KEY%2CNEWSLETTER_SECRET%2CCRON_SECRET%2CSTRIPE_SECRET_KEY%2CNEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY%2CSTRIPE_WEBHOOK_SECRET%2CEMAIL_FROM&envDescription=Secrets%20for%20the%20shop%3A%20see%20docs%2Fdeploy.md.%20Make%20each%20secret%20with%20openssl%20rand%20-base64%2032.&envLink=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop%2Fblob%2Fmain%2Fdocs%2Fdeploy.md&demo-title=One%20Page%20Shop&demo-description=A%20small%20online%20shop%20with%20its%20own%20checkout%2C%20tax%2C%20orders%20and%20admin.&demo-url=https%3A%2F%2Fgithub.com%2Fjpaosull%2Fyifshop&demo-image=https%3A%2F%2Fraw.githubusercontent.com%2Fjpaosull%2Fyifshop%2Fmain%2Fdocs%2Fimages%2Fbanner.png)
```

It copies the repository into your GitHub, creates a Neon database and a Resend account on their free plans (the `stores` parameter), and asks for the secrets in the `env` parameter. The build then applies the database migrations by itself (`vercel.json`). Things to know:

- Enter a placeholder for `STRIPE_WEBHOOK_SECRET` (for example `whsec_pending`) and replace it in step 5. `pnpm launch:check` fails until it is real.
- Start with Stripe **test** keys if you like; step 5 swaps in live ones.
- `demo-image` points at `docs/images/banner.png`: add that image or drop the parameter.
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
| `SETUP_TOKEN` | Recommended: one more value from `openssl rand -base64 32`. `/admin/setup` (step 6) then asks for it, so only you can create the first owner |
| `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET` | Step 5. The publishable key is read at build time: redeploy after changing it |
| `RESEND_API_KEY`, `EMAIL_FROM` | Step 3 |
| `CHECKOUT_ENABLED` | `true` on launch day (step 7) |

## 3. Email (Resend)

The shop sends through **Resend** (`RESEND_API_KEY`, `EMAIL_FROM`). Without a key emails are only printed in the server log.

1. Add Resend from Vercel's Storage tab (or make a key at resend.com).
2. Add your sending domain in Resend and the DNS records it shows (SPF, DKIM) where your domain is managed. Wait for it to say Verified.
3. Set `EMAIL_FROM` to `My Shop <orders@myshop.example>` on that domain. Resend refuses other senders.

## 4. Domain

Vercel project, Settings, Domains: add `myshop.example`, and add the DNS record Vercel shows. Set `BETTER_AUTH_URL` to that address, `url` in `src/shop.config.ts`, and redeploy. Passkeys and sign-in cookies are tied to the host, so decide the domain before customers sign up.

## 5. Stripe live

1. Activate your Stripe account (business details, bank account). Stripe has to approve it; this can take days.
2. Put the **live** secret and publishable keys in Vercel and redeploy.
3. Register the webhook for every event the shop handles. This needs the key and the public address; it refuses a live key without `--live`:

```bash
STRIPE_SECRET_KEY=sk_live_... pnpm stripe:setup --url https://myshop.example --live
```

(`--dry-run` shows the plan without calling Stripe.) It prints `STRIPE_WEBHOOK_SECRET=whsec_...` once: store it in Vercel and redeploy. If any product offers subscriptions, also turn on Smart Retries in Stripe's Billing settings.

## 6. The first admin

Open `https://myshop.example/admin/setup` straight after the first deploy. While the shop has no admin, that page creates the owner: enter your name and email, open the sign-in link it emails you, and scan the QR code with an authenticator app. Once an owner exists the page is gone for good.

Set `SETUP_TOKEN` (step 2) so a stranger can't get there first: the page then asks for it, or open `/admin/setup?token=<SETUP_TOKEN>`.

From a terminal instead, `pnpm admin` talks to the database in your environment, so point it at production deliberately:

```bash
set -a; source .env.production.local; set +a
pnpm admin create-owner --email you@myshop.example --name "Your Name"
pnpm admin sign-in-link --email you@myshop.example --base https://myshop.example
```

`dev-login` refuses to run against production, by design. Delete `.env.production.local` afterwards.

## 7. Launch check

```bash
pnpm launch:check --env-file .env.production.local
```

It lists what is still a placeholder: exchange rates in `src/lib/checkout/fx.ts`, the IBAN if offline payment is on, seller details and support email, the legal pages' template notice (have them checked, then set `legal.reviewed`), missing secrets and Stripe in test mode. Fix everything it fails on, then set `CHECKOUT_ENABLED=true`, redeploy, and switch each market on in the admin under Markets. Place a real small order and refund it.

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
