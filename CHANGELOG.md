# Changelog

## Unreleased

- Delivery and collection dates, click and collect, and capacity (`docs/delivery-dates.md`), all off by default. A stock location can be a collection point (opening hours, instructions, preparation time, a fee per market): checkout offers Delivery or Collect, a collection order needs no address, takes its stock from the point, is taxed in the point's country, and goes through fulfilment as "Ready for collection" (with its own email) then "Collected". Per market and method, customers can choose a day and time slot (open days, closed dates, cut-off time, notice with a per-product override, how far ahead), with optional capacity per day, per slot and per product ("20 cakes a day"), checked again under a lock when the order is made (an `over_capacity` exception if a day filled while paying). Dates aren't offered for subscriptions, pre-orders or backorders. New admin screens Delivery dates and Orders due (with a printable production list); the MCP tool `orders_due`, the due day in `get_order`, and `noticeDays` / `dailyLimit` in `pnpm product add`. Migration `0021_dates_and_collection`.
- Choose how much of your stock is offered for sale (`docs/features.md`, "How much is offered for sale"): hold back units per location, a "Sells online" switch per location, limited runs ("only sell 50", with "38 of 50 sold" in the admin), purchase limits per order and per customer over a period, keep selling when out of stock (backorder, marked on the order line), and the "Only N left" figure (`lowStockShown` in `src/shop.config.ts`, or per variant). Checked at add to cart, cart, checkout and again inside order creation under a lock. Admin variant, product, stock, bulk editor and location screens, `pnpm product add` and the MCP tools (`set_held_back`, `set_selling_limits`) set them. Migration `0020_inventory_controls`. The buyer-matching code moved from `src/lib/medicines/identity.ts` to `src/lib/buyers/identity.ts`.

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
