# Age-restricted products: alcohol, tobacco, vapes

The template can sell alcohol, tobacco, and vapes and other nicotine products (e-liquid, pouches). All of it
is **off in every market** until you switch a category on for a market where you are licensed. Ordinary
products work as before, and a shop that never switches anything on is unaffected.

> **This is not legal advice.** The rules on selling these products at a distance differ by country, and often
> by region. Talk to an adviser in each country you sell to before you switch anything on. See
> [Before you switch it on](#before-you-switch-it-on).

## The module

All of this is the **age-restricted module**, `src/modules/age-restricted` (see [modules.md](modules.md)): its
rules, the date of birth step, the entry gate, the restricted-goods payment provider, the age-verification
provider, its admin cards and its tests (`test/modules/age-restricted`). Core knows none of it by name; it
asks the module through the hooks in `src/lib/modules`. A shop that will never sell these goods can delete the
folder and its line in `src/modules/index.ts` (`pnpm modules:check age-restricted` proves the rest still
builds). The product columns (`restricted`, `min_age`, a variant's `volume_ml` and `abv_bp`) and the order
columns (`birth_date`, `age_declared_at`, `minimum_age`) stay on core's tables; with the module gone, a product
still marked restricted is simply not sold.

## What you get

- **A category per product**: `alcohol`, `tobacco` or `nicotine` (Catalogue > product > Age restriction, or
  `restricted` in a product file). A product can also have its **own minimum age**, which can raise the
  market's age but never lower it. Alcohol variants have a **volume (ml)** and **strength (% ABV)**, used for
  minimum unit pricing.
- **Rules per market**: whether each category is sold there and from what age. Legal defaults are in
  `src/modules/age-restricted/markets.ts` (18 in Ireland, the UK and the EU; 21 in the US). Your choices are in
  `src/shop.config.ts` under `restricted`.
- **Storefront**:
  - Where a category isn't sold, its products show as "Not available in this country" with no add to cart button.
  - An **entry age gate** ("Are you 18 or over?") appears in markets that sell anything restricted. "Yes"
    is remembered for 30 days in a cookie. "No" leads to a polite page and stores nothing.
  - Product pages show who may buy, plus any warning text you set.
- **Checkout**:
  - A cart with a restricted item asks for a **date of birth** and a **declaration** ("I'm 18 or over, and
    whoever receives the parcel will be too").
  - The date is checked against the market's age in the shop's time zone (a birthday today counts).
  - Both are stored on the order, included in the customer's data export, and erased with their account.
  - Guest checkout still works.
- **Server-side checks**: the cart, the checkout and the admin always check again on the server.
  - Is the category sold in this market?
  - Is the customer old enough?
  - Is the price at or above any minimum?
  - Is a subscription mixed in?
- **Payments**: Stripe never sees a restricted cart. The whole order is paid with a **restricted-goods
  payment provider**, or offline (bank transfer) when that is on. Otherwise checkout explains that these
  items can't be paid for online yet.
- **Age verification**: optionally, an ID-check provider. With one, an order with restricted items waits in
  **Being checked** (`awaiting_checks`) until the provider answers:
  - pass: the order goes on as usual;
  - fail: it is cancelled, refunded and its stock released.
  Staff can also decide a check by hand from the order page.
- **Fulfilment**:
  - Packing slips and address labels say "Age-restricted: check ID / adult signature on delivery".
  - Carrier labels are bought with an `ageCheck` flag, so an adapter must buy the carrier's adult-signature
    service.
  - The Fulfilment queue marks these orders.
- **Admin**:
  - Markets shows which categories are on per market, with the age and any minimum price (read only: change
    them in code).
  - Orders show the date of birth, declaration and check status.
  - Every change is audited (the date of birth is redacted in the audit log).
- **`pnpm launch:check`**:
  - WARNs with the licences you need once a category is on.
  - FAILs if a category is on with no way to pay.
  - FAILs if a `fake` provider is configured.

## The switches

```ts
// src/shop.config.ts
restricted: {
  // Per market, per category. Leave out to keep it off.
  markets: {
    ie: { alcohol: { sell: true } },
    uk: { alcohol: { sell: true }, nicotine: { sell: true, minimumAge: 21 } }, // your own higher age
  },
  ageGate: true, // the entry "Are you over N?" question
  warnings: {
    alcohol: [],
    tobacco: [],
    nicotine: ["This product contains nicotine which is a highly addictive substance."],
  },
  noDiscounts: ["tobacco", "nicotine"], // discount codes don't apply to these
},
```

| Setting | Where | Default |
| --- | --- | --- |
| Category sold per market, own higher age | `shop.config.ts` `restricted.markets` | off everywhere |
| Legal minimum age per market and category | `src/modules/age-restricted/markets.ts` `minimumAge` | 18 (IE, UK, EU), 21 (US) |
| Alcohol minimum unit price | `src/modules/age-restricted/markets.ts` `alcoholMinimumPrice` | Ireland only |
| Entry age gate | `restricted.ageGate` | on |
| Warning text on product pages | `restricted.warnings` | none |
| Categories excluded from discounts | `restricted.noDiscounts` | none |
| Restricted-goods payment provider | `RESTRICTED_PAYMENT_PROVIDER` | `none` |
| Age-verification provider | `AGE_VERIFICATION_PROVIDER` | `none` |
| Offline payment (the fallback) | `offlinePayment.enabled` | off |

Other rules that come with these settings:

- **Subscriptions.** Restricted products can't be subscribed to, and can't share a cart with a subscription:
  renewals run on Stripe Billing.
- **Minimum unit pricing (MUP).**
  - In a market with a minimum, the admin refuses any price or sale price below it, and so does the cart.
  - Ireland: 10 cent per gram of alcohol, where grams = ml × ABV × 0.789, rounded up to the cent.
  - Discounts are never spread over alcohol in a market with a minimum, so a code can't push it below the
    floor.
  - Scotland and Wales have MUP too, but England doesn't. The UK market has no minimum by default; a shop
    that only ships to Scotland or Wales should set one.
  - Check the rate in `markets.ts` before relying on it.

## Payment provider interface

Stripe's restricted businesses list excludes tobacco, e-cigarettes and e-liquid, and alcohol needs its prior
approval. Carts with restricted items therefore go to a second provider. The contract is
`RestrictedPaymentProvider` in `src/modules/age-restricted/payments/types.ts`. The template has `none` and a `fake`
for tests and local trials (refused in production). It has no real adapter yet.

An adapter must:

1. **`createPayment`**: create a hosted payment for the amount and currency given, and return its id, status
   and the page to send the customer to.
   - Idempotent on `idempotencyKey`: asked twice, return the same payment.
   - The `returnUrl` must come back to the shop unchanged.
   - Keep `reference` (the shop's payment row id) with the payment.
2. **`retrievePayment`**: return the payment's current state. Used on the return page when the webhook
   hasn't arrived.
3. **`cancelPayment`**: cancel an unpaid payment. Idempotent; a paid payment throws.
4. **`refund`**: refund part or all of a paid payment. Idempotent on `idempotencyKey`.
   - A definite refusal throws `PaymentGatewayError` with `retryable: false`.
   - A timeout or unclear answer throws with `retryable: true`. The shop then retries with the same key.
5. **`parseWebhook`**: verify the signature *before* parsing anything, then return events.
   - `payment.updated`: carries the payment.
   - `refund.updated`: carries the cumulative amount refunded.
   - Each event needs a unique id; it is processed once.

Register it in `src/modules/age-restricted/payments/registry.ts` under a short lower-case name, and set
`RESTRICTED_PAYMENT_PROVIDER` to that name. Its webhook URL is `/api/webhooks/payments/<name>`.

What the shared code does for every adapter:

- Payments are stored as `<name>:<id>` in the same payments table as Stripe's.
- The order is created once, through the same path (`createOrderFromPayment`), from the server-priced
  snapshot taken at checkout.
- Refunds from the admin go through the same `sendRefund`.

Two things the adapter must handle itself:

- The payments reconciliation job covers Stripe only. Rely on the provider's webhooks being retried.
- The failed-webhook replay job covers Stripe only.

## Age-verification provider interface

`AgeVerificationProvider` in `src/modules/age-restricted/age-verification/types.ts`. The template has `none` (the default) and
`fake` (tests only, refused in production).

- **`start`** opens a check for an order. It gets the order reference, name, email, date of birth, address
  and minimum age.
  - Idempotent on `reference`: started twice, return the same check.
  - It may answer at once (`passed`/`failed`) or later (`pending`).
- **`status`** returns the current answer for a check id. The `orders` job polls pending checks.

How the order moves:

1. **Waiting.** With a provider set, a new order with restricted items moves from paid to **awaiting_checks**
   (through `moveOrder`, so the status log records it). The check starts straight away and the scheduled
   `orders` job retries it.
2. **Pass.** The order moves to its usual hold (or to processing).
3. **Fail.** The order is cancelled, its stock released and a full refund recorded and sent. A card or
   provider payment is refunded through the provider. An offline payment opens a "refund by hand"
   exception.
4. **Staff.** Staff can pass or fail a pending check from the order page, with a note. Audited.

The order's checks are a list (`orders.checks`), so another kind of check can be added later without a new
status. The order waits while any check is pending.

With `none`, orders go ahead on the date of birth and declaration. The order records that as the check.
Many countries expect a real age check for online sales of alcohol and tobacco; `launch:check` warns about
this.

## Carrier labels

`LabelShipment.ageCheck` (`src/lib/shipping-labels/types.ts`) is set for any parcel with a restricted item,
with the recipient's minimum age. A real label adapter must buy the carrier's adult-signature or ID-on-delivery
service for it, and refuse if the carrier can't do that.

## Before you switch it on

This is not legal advice. Points to raise with an adviser:

- **Licences.** You may need a licence to sell alcohol at a distance, and a retail licence or registration
  for tobacco and nicotine products. Some countries ban online sales of some of these products outright.
- **Excise and labelling differ by country.** Duty, tax stamps, health warnings, ingredient and allergen
  labelling, and packaging rules are national. The warnings setting only shows text; it doesn't make a
  product compliant.
- **Payments.**
  - Stripe doesn't accept tobacco, e-cigarettes or e-liquid at all, and alcohol needs its prior approval.
  - You need a processor that accepts your products (a high-risk or specialist acquirer), or offline
    payment.
- **Cross-border EU sales.** Sending excise goods (alcohol, tobacco) to consumers in another EU country
  usually means paying excise in the destination country, often through a tax representative there.
- **United States.**
  - Selling vapes and e-liquid by mail falls under the PACT Act: registration, state reporting, age
    verification at sale and adult signature at delivery.
  - USPS won't carry them, and most private carriers won't either.
  - Alcohol shipping is regulated state by state.
- **Age checks.**
  - A date of birth and a tick box is the minimum.
  - Many places expect a real check at sale (an age-verification provider) and at delivery (ID or adult
    signature).
- **Advertising and promotions.** Some countries restrict discounts and promotions on these products (see
  `noDiscounts`) and how they may be advertised.

Run `pnpm launch:check` after switching a category on. It lists what it can see; it can't see your licences.
