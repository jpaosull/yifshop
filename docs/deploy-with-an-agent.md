# Deploying the shop with an agent

For an AI agent that controls a browser (Claude, for example) and has been asked to deploy this shop for someone. A person can follow it too. [deploy.md](deploy.md) explains each step in more depth. "The person" below is who you are working for.

## Ask first

Get these before you begin so you are not stopped half way:

1. **The shop's name and the domain** it will live on (`myshop.example`).
2. **Whether the shop is for business use.** Vercel's free Hobby plan is non-commercial only. A business needs Vercel Pro. If the account is not on Pro, tell the person and let them upgrade or approve it themselves. Never pay or upgrade without their say-so. If they decline, stop.
3. **Their Stripe account**: do they have one, and is it activated for live payments? Which country and currency?
4. **The support email**, and the **owner's** name and email for the admin.
5. **The GitHub account or organisation** to copy the shop into.

The browser should already be signed in to Vercel, GitHub and Stripe. If a sign-in, passkey, one-time code or captcha appears, **stop and hand over**. Never type a password or code for them.

Do one step at a time, and check the result on the page before moving on. Match screens by what they do, not by exact wording.

## 1. Open the Deploy button

Open the "Deploy with Vercel" URL from [deploy.md](deploy.md). As written it copies the template, `jpaosull/yifshop`, into the person's GitHub account. If they already have their own copy with changes, replace `jpaosull%2Fyifshop` in the URL with their repository; ask which, do not guess.

## 2. Create the repository copy

Choose the GitHub account the person named and keep the suggested name. If Vercel asks to install or authorise its GitHub app, that is expected; if GitHub asks for a passkey or code, hand over.

## 3. Add the stores

Add **Neon** (Postgres) and **Resend** (email), each on the **free plan**. Pick the Neon region nearest the customers. If any screen asks for a card, a paid plan or an upgrade, stop and ask the person.

## 4. Enter the environment variables

The form asks for the secrets. For each of `BETTER_AUTH_SECRET`, `GUEST_TOKEN_SECRET`, `ADMIN_ENCRYPTION_KEY`, `NEWSLETTER_SECRET` and `CRON_SECRET`, generate a different random value locally (`openssl rand -base64 32`) and paste it. **Never write a secret in chat, a file or a report.** Set `BETTER_AUTH_URL` to the chosen domain with `https://`, `EMAIL_FROM` to `Shop name <orders@domain>`, the Stripe keys to what the person gives you (test keys are fine at this point), and `STRIPE_WEBHOOK_SECRET` to the placeholder `whsec_pending`. For `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` enter Cloudflare's always-pass test keys from `.env.example` for now; step 8b replaces them.

## 5. Deploy, and retry if a store wasn't ready

Click Deploy and wait two to four minutes.

- **Success**: go on.
- **"One or more integration resources failed to provision"**: a store was still being set up. Nothing needs fixing. Wait 60 to 120 seconds, check Storage lists Neon and Resend, then Deployments, the menu (...) on the failed one, Redeploy. If it fails again wait three to five minutes and retry. After three failures, stop and tell the person the message and time.
- **A build error in the log**: do not redeploy in a loop. Give the person the last 30 lines.
- **Cron jobs**: once the deployment is up, Settings, Cron Jobs should list six jobs (`/api/internal/cron/...`). They run with `CRON_SECRET`, which Vercel sends itself; if the list is empty or a manual run answers 401 or 503, `CRON_SECRET` is missing from Production: add it and redeploy. The free Hobby plan runs them once a day, which is expected.
- The build applies migrations by itself. A line "no database URL found. Skipping" means Neon is not connected to Production: connect it in Storage and redeploy.

## 6. Domain and email

Settings, Domains: add the domain. If its DNS is managed at Vercel, accept the records; otherwise give the person the exact records to add where the domain is managed, and **hand over**. In Resend add the sending domain and give the person its DNS records the same way. Wait for both to verify (minutes to hours).

## 7. Database contents

Seeding needs the person's terminal: ask them to run `pnpm db:migrate` and `pnpm db:seed` against production as [deploy.md](deploy.md) step 1 says, after editing `src/db/seed.ts` to their products. Do not seed for them without asking: it overwrites product edits.

## 8. Stripe live mode (hand over)

**Stop and hand over** for: activating the Stripe account, adding bank or identity details, and revealing the live keys. The person gives you the live secret and publishable key (or enters them in Vercel themselves). Update the Vercel variables, redeploy, then ask them to run, or run for them only with their say-so:

```bash
STRIPE_SECRET_KEY=sk_live_... pnpm stripe:setup --url https://<domain> --live
```

It prints `STRIPE_WEBHOOK_SECRET=whsec_...` once. Put it in Vercel (never in chat) and redeploy. Never run it against a live key without `--live` and the person's yes.

## 8b. Bot protection (hand over for Cloudflare)

Follow [deploy.md](deploy.md) step 5. **Hand over** for signing in to Cloudflare: the person creates the Turnstile widget (hostnames: the domain and the `*.vercel.app` address, mode Managed) and enters the two keys in Vercel for Production themselves, or gives them to you to enter there (never in chat). Keep the test keys on Preview. Redeploy. In Stripe, Radar, Rules, show the person the CVC and postcode rules and let them switch them on. In Vercel, Firewall, add the bypass rule for `/api/webhooks/` and `/api/internal/cron/` first, then set Bot Protection to Log; tell the person to move it to Challenge after a day and to check Stripe's webhook deliveries afterwards. Do not put Cloudflare's proxy in front of the site.

## 9. First owner

Open `https://<domain>/admin/setup` (with `?token=<SETUP_TOKEN>` if one was set; the person pastes it, never put it in chat) straight after the first deploy: a new shop belongs to whoever finishes setup first. Let the person type their name and email, open the sign-in link from their inbox, and scan the authenticator QR code themselves. The terminal route (`pnpm admin create-owner`, [deploy.md](deploy.md) step 7) is the fallback.

## 10. Launch check

Run `pnpm launch:check --env-file <pulled env file>` and give the person the list of FAIL lines. Do not set `CHECKOUT_ENABLED=true` or switch markets on until they say so.

## Rules

- Never pay for, upgrade or start a trial without the person's say-so.
- Never delete a project, store, database or repository to start over.
- Never copy a secret out of Vercel into chat, a file or a message.
- Redeploy at most three times in a row.
- Report back: the site address, the repository, what is verified (domain, email, Stripe webhook), and what is left for the person.
