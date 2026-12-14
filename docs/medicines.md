# Non-prescription medicines

The shop can sell medicines that don't need a prescription: **general sale** (paracetamol in small packs,
say) and **pharmacy-only** (sold under a pharmacist's supervision). Both are off in every market until you
switch them on. **Prescription-only medicines can't be sold**: there is no prescription flow, and the admin,
the product file and the seed all refuse them.

## Not medical or legal advice

This template gives you tools: categories, ingredient checks, questions, limits and a review queue. It does
not know which medicines you may sell, in what pack sizes, with which questions or to whom. Those rules come
from the law where you sell and from your regulator, and they change. Before you switch medicines on:

- Register as an online seller of medicines with the national regulator of each country you sell to (in
  Ireland the HPRA, with the pharmacy registered with the PSI; in the UK the MHRA and the GPhC; elsewhere in
  the EU your national competent authority). `src/modules/pharmacy/markets.ts` names them per market.
- Have a pharmacist decide your product list, the health questions, the limits and the clash rules, and
  review orders. Nothing here replaces their judgement.
- Check your payment provider accepts medicines (Stripe takes these orders like any other).
- Show the EU common logo where required (below).

Nothing in this document or the code is medical or legal advice. If in doubt, ask your regulator and a
lawyer.

## The module

All of this is the **pharmacy module**, `src/modules/pharmacy` (see [modules.md](modules.md)): its rules, the
health questions, the pharmacist's queue (`/admin/pharmacy`, pages in `src/modules/pharmacy/admin`), its
tables (`src/modules/pharmacy/tables.ts`), the EU common logo, and its tests (`test/modules/pharmacy`). Core
knows none of it by name; it asks the module through the hooks in `src/lib/modules`. A shop that will never
sell medicines can delete the folder and its line in `src/modules/index.ts` (`pnpm modules:check pharmacy`
proves the rest still builds). Its tables then sit unused, and the product's `medicine` column stays on core's
table: a product still marked as a medicine is simply not sold.

## What you get

- **Product page**: the legal category, active ingredients and strengths, units a pack, your warnings and a
  link to the patient leaflet. In a market that doesn't sell the category the product says "Not available
  in this country" and can't be added to a cart.
- **Cart and checkout**, checked on the server every time (cart, checkout page, payment, and again when the
  order is written):
  - Two products with the **same active ingredient** can't be in one order (two paracetamol products, say).
    Two packs of one product are fine, within its limits.
  - **Clash rules** you define: pairs or groups of ingredients, each with a reason and an action. `block`
    stops checkout with the reason; `review` sends the order to a pharmacist. One product that holds both
    ingredients is not a clash.
  - **Quantity limits** per product (packs) or per ingredient (packs of any product with it, or milligrams),
    per order or per customer over a number of days. A customer is matched by account, by normalised email
    (case, `+tags` and Gmail dots ignored) and by normalised delivery address, so checking out again as a
    guest doesn't reset the count. The message doesn't say what someone bought before.
  - **Health questions** per product (yes/no, a choice, or a number with ranges). Each answer leads to
    `allow`, `warn` (a message the customer must tick as read), `block` (a message, and no sale) or `review`
    (a pharmacist decides).
  - Medicines can't be subscribed to, or bought with a subscription. `medicines.noDiscounts` keeps discount
    codes off chosen categories.
- **Pharmacist review**: an order with a pharmacy medicine (unless you chose `"when_flagged"`), a review
  answer, a review clash rule or an interaction finding is paid for as usual and then waits on hold
  (`awaiting_checks`, a `pharmacist_review` check). It appears under **Pharmacy** in the admin with the
  answers, the reasons and the buyer's medicine orders of the last 90 days. Approve releases it to be
  prepared; reject cancels it, refunds the payment, puts the stock back and emails the customer. You can add
  a note to the customer either way.
- **Admin**: a Medicine card on each product (category, ingredients, pack, leaflet, warnings, questions,
  limits) and **Pharmacy > Ingredients and clash rules**. Every change and every decision is in the audit
  log, without the health answers or the pharmacist's reasons.

## The switches

All in `src/shop.config.ts`, `medicines`:

```ts
medicines: {
  // Per market, per category. Leave one out to keep it off.
  markets: { ie: { general_sale: { sell: true }, pharmacy_only: { sell: true } } },
  // "always": every order with a pharmacy medicine waits for a pharmacist.
  // "when_flagged": only when an answer, a clash rule, a limit or the interaction provider says so.
  pharmacyOnlyReview: "always",
  // Categories discount codes never apply to.
  noDiscounts: [],
  // The EU common logo (below).
  commonLogo: { registerUrl: null, image: null, alt: "EU common logo: check that we are registered" },
},
```

Give each pharmacist an admin account with the **pharmacist** role (Admins in `/admin`, or
`pnpm admin create --email ... --name ... --role pharmacist`). Pharmacists can review orders, manage
ingredients, clash rules and medicine details, and read the catalogue and orders. Owners and staff can do
the same. Support staff see that an order is waiting for a pharmacist, but not the answers.

## The EU common logo

EU law (Directive 2001/83/EC, article 85c) requires every page of a site selling medicines to the public at
a distance to show the EU common logo, linking to the seller's entry in the national regulator's list. The
template **doesn't ship the logo**: you get the official artwork from your regulator when you register.

- Put the file in `public/` and set `medicines.commonLogo.image` (e.g. `"/eu-common-logo.png"`). Use it as
  issued; don't redraw or recolour it.
- Set `medicines.commonLogo.registerUrl` to your entry on the regulator's register.

Until then the footer of each EU or Irish market that sells medicines shows a dashed placeholder box, and
`pnpm launch:check` fails without the link and warns without the image.

## Health answers are special-category data

Answers to health questions are health data (GDPR article 9). The shop:

- stores them only on the order line, with a snapshot of the questions as asked (the copy in the payment
  snapshot is removed once the order is written);
- shows them only to roles with `medicines:review` (owner, staff, pharmacist), on the Pharmacy pages and the
  order page;
- never writes them to the audit log or the server logs;
- includes them in the customer's data export, and erases them when the account is deleted, or for a guest
  from Customers > "Erase a guest's data" (an order still waiting for a pharmacist, whatever its status,
  keeps them until decided and is erased then).

Tell customers in your privacy notice that you ask these questions, why, who sees the answers and how long
you keep them.

## Why an order over a limit is held, not refused, at payment

The cart and the checkout refuse an order over a limit. Two checkouts by the same person at the same moment
(two tabs, two guest carts) could both pass those checks, so the limits are checked once more when the order
is written, under a database lock per account, email and address. By then the customer has paid, so the
order isn't refused: it waits for a pharmacist with the reason "Checked again when the order was placed",
who will usually reject it (which refunds it).

## Interaction provider interface

The shop's own rules always run. A licensed drug-interaction database can add to them: its findings act like
clash rules (`block` or `review`). Set `MEDICINE_INTERACTIONS_PROVIDER`:

- `none` (the default): only your rules.
- `fake`: for tests and local trials; it knows only the pairs a test gives it. Ignored in production, and
  `pnpm launch:check` fails on it.
- A real adapter: implement `InteractionProvider` (`src/modules/pharmacy/interactions/types.ts`), register it
  in `src/modules/pharmacy/interactions/registry.ts` and read its keys in `src/lib/security/env.ts`.

The provider is told the products and their ingredients, never anything about the customer. If it fails or
takes over 8 seconds the order goes to a pharmacist instead.

## Adding medicines

In the admin: add the ingredients under **Pharmacy > Ingredients and clash rules**, then open a product and
fill in its Medicine card. Or with a product file (`pnpm product add --file product.json`): a `medicine`
object with the category, the ingredients by name (new names join the list), and optionally `unitsPerPack`,
`doseForm`, `leafletUrl`, `warnings`, `questions` and `limits`. The `add-product` skill has an example. The
seed accepts the same in `src/db/seed.ts` (`medicine` on a product); the default sample products have none.

## Before you switch it on

`pnpm launch:check` lists what's missing. In short: registration with the regulator, a pharmacist for
pharmacy medicines, the EU logo and its link in EU markets, a real (or no) interaction provider, a privacy
notice that covers health questions, and a pharmacist's sign-off on every product's questions and limits.
