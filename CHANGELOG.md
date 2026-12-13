# Changelog

## Unreleased

- Tools for developers and AI agents (`docs/ai-tools.md`): `pnpm yifshop` as one front door to the scripts, `npx create-yifshop` (in `create-yifshop/`, not yet published), a Claude Code plugin and marketplace (`.claude-plugin/`, `plugins/yifshop/`), and `public/llms.txt` with `llms-full.txt`.
- First-run setup page (`/admin/setup`): a new deployment makes its first owner in the browser, locked down by an optional `SETUP_TOKEN`; template version and "Check for updates" on the admin home; an `Update shop` GitHub workflow that brings template releases into a shop as a pull request (`docs/updating.md`).

## 0.1.0

First version of the template.

- Storefront with markets (Ireland, UK, EU, US), variants, stock, personalised fields, pre-order and coming soon, sales and subscriptions.
- Own checkout with Stripe card payment, discount codes, delivery rates, VAT worked out in-house and optional bank transfer.
- Orders with a status history, a short change-or-cancel window, partial shipments, returns and refunds.
- Customer accounts (email link, passkey, Google, Apple) and guest orders.
- Admin with catalogue, prices, stock, orders, customers, discounts, shipping, suppliers and purchase orders, an exceptions queue and an audit log; staff sign in with an email link and an authenticator app.
- Setup and launch: `pnpm quickstart`, local Postgres in Docker, `pnpm admin dev-login`, `pnpm stripe:setup`, `pnpm launch:check`, legal page templates, Vercel and Neon deploy guide, CI.
