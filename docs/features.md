# Features in depth

How sales, pre-orders, coming-soon products, how much of your stock is offered for sale, changing an order after paying, subscriptions, age-restricted products, medicines and the tax rules work. Running the shop day to day (fulfilment, returns, stock, purchase orders, scheduled jobs) is in [operations.md](operations.md).

## Sales

Any variant can have a **sale price** in any market, below its price there, with an optional start and end time (the shop's time zone, `timeZone` in `src/shop.config.ts`). Set it in the admin on the product's page: per variant in its price form, or for the whole product with **Put on sale** (a percentage off every variant in one market) and **End sale**.

- While the sale is on, the product cards show a Sale badge, the sale price and the struck-through was-price; the product page adds the saving and when the sale ends; the cart, checkout, order page and confirmation email show what each line saves and "You save" in the totals.
- The sale window is checked whenever a price is read, so a sale starts and stops on time with nothing to run. A cart priced at checkout pays what the price is at that moment.
- **EU price-reduction rule (Omnibus Directive)**: in the IE and EU markets (`omnibus` in `src/lib/markets.ts`) the struck-through price is the lowest price charged in the 30 days before the sale started, taken from `price_history`, and the product page says so ("Lowest price in the 30 days before the sale"). The sale "started" when its price really began to be charged without a break: the later of its start time and when it was set (a start typed in the past doesn't count earlier), and a sale that ended and was set again starts again. If that lowest price isn't above the sale price, or no price was charged before the sale at all (a product priced on sale from the start), the sale price is charged but not shown as a reduction (no struck-through price, no badge, no saving). In the UK and US the was-price is the regular price.
- Every price or sale change made in the admin is written to `price_history`, which the database refuses to edit, and to the audit log.
- Discount codes apply on top of sale prices (a 10% code takes 10% off the sale price).
- Each order line keeps the was-price the customer saw (`order_lines.compare_at_minor`), so the order and its emails show the saving even after the sale ends.

The one function every price read goes through is `getEffectivePrices` in `src/lib/catalog/pricing.ts`.

## Pre-order and coming soon

Each product has an **availability**, set in the admin on the product's page or in the seed file:

| Availability | In the shop | Can it be bought? |
| --- | --- | --- |
| On sale | A normal product | Yes |
| Pre-order | Badge and a "Pre-order" button, with when it is expected | Yes. The customer pays today, exactly like any order |
| Coming soon | Badge, no buy button, a sign-up form | No. It doesn't even need a price yet |

**Expected** is free text read after the word "Expected" ("March 2027", "in spring"). Leave it empty to promise no date.

How a pre-order runs:

- The customer is charged when they order. The cart, checkout, confirmation email and order page all say it is a pre-order and when it is expected.
- An order with a pre-order in it is sent in one parcel when the pre-ordered item is ready. Ordinary items in the same order wait with it, and the customer is told so before paying.
- The order remembers what the customer was told, even if you change the product later.
- A variant's stock count on a pre-order product is how many can still be pre-ordered (the size of the first batch). Leave stock uncounted for no limit.
- In the admin, Orders has a "Pre-orders only" filter. Pre-orders wait in "Being prepared" until you mark them shipped.

How coming soon runs:

- Visitors leave an email on the product page. They agree to one email about that product and nothing else.
- When you switch the product to on sale or pre-order, open it in the admin and press "Email the people waiting". Each person is emailed once; pressing again only reaches people who signed up since, or whose email failed.

Before you offer pre-orders, know that the date is a promise and you are holding customers' money until you deliver. If the date slips, tell them and offer a refund (refunds work the same as for any order). Online buyers in the EU and UK can generally cancel before the goods arrive, and a long gap between payment and delivery leaves more room for card disputes. Check the rules for where you sell before taking pre-orders months ahead.

## How much is offered for sale

Every setting here is optional and per variant (or per stock location); left blank, the shop sells everything it has, as before. Set them in the admin on the variant's page ("Selling") and the product's page ("Purchase limits"), on the stock screens, with `pnpm product add` (the `add-product` skill) or the shop's MCP tools (`set_selling_limits`, `set_held_back`). Every change is in the audit log. Code: `src/lib/selling` (rules, database reads, the order-time check, admin specs).

| Setting | What it does |
| --- | --- |
| **Hold back** (per location) | Units kept back from sale: they stay on hand but the website sells only the rest. Available to sell = on hand − committed − held back, never below 0. Inventory, a variant's stock page ("Hold back" in the stock dialog) or the bulk stock editor. |
| **Sells online** (per location) | Untick for a shop floor or showroom: its stock doesn't count towards what the website can sell. Locations, edit a location. |
| **Limited run** | "Only sell 50 of this", optionally named ("First batch"). Counted from when it is set: units on orders since then that aren't cancelled or refunded (a cancelled line's units are freed again; a return doesn't free units unless the order is refunded). Once reached, the variant shows as sold out even if stock remains. The admin shows "38 of 50 sold". Raise it and the count carries on; tick "Start counting again" for a new batch; clear it to stop. |
| **Limit per order** | At most N units of the variant (or of the product across its variants) in one order. The product page says "Limit 2 per order" and the quantity menu stops there. |
| **Limit per customer** | At most N units every so many days per buyer, matched by account, by email or by delivery address (any one is enough, the same matching as the medicine limits). Only orders placed since this was released carry the email and address keys; older orders are matched by account. |
| **Keep selling when out of stock** | The variant can be bought at 0 available. The extra units are a backorder: the line says "On backorder, expected …" in the cart, checkout, email and order page (with your note, if you set one), the order stands, and the units are taken from stock when it arrives (no "oversold" alert). |
| **"Only N left"** | The product page says "Only 3 left" when available is at or below a threshold: `lowStockShown` in `src/shop.config.ts` (5, as the template always did; `null` turns it off), or the variant's own figure (0 never). |

The limits are checked when adding to the cart, on the cart and checkout pages, when Pay is pressed, and again inside the order's transaction under a lock (the variant row for a limited run, each buyer key for limits per customer), so two checkouts at once can't both slip through unseen. The customer has already paid by then, so an order that went over is written and an `over_limit` exception asks a person to cancel and refund it, or send it anyway.

Subscriptions: a subscription line counts every delivery that can fall in a per-customer window (weekly with "2 per 30 days" is refused at checkout). Renewals are never blocked by purchase limits (the customer agreed when subscribing), but they do count towards a limited run, and a renewal that goes over one is flagged like any other order. A signed-in customer's guest cart is checked against their account's orders too.

## Delivery dates, click and collect, and capacity

Customers can collect from one of your stock locations, choose the day (and time) their order is delivered or collected, and you can limit how many orders, or how many of a product, are due on one day. A printable **Orders due** list adds up what to make each day. All off until switched on: see `docs/delivery-dates.md`.

## Changing or cancelling after paying

You can give customers a few minutes after paying to fix a typo in their delivery details or cancel the order themselves, from the link in their confirmation email. It is **off** until you switch it on in the admin under Settings, **Orders** (Off, 15, 30 or 60 minutes; owner only). While it is on, the product page, cart and checkout say how long they have, and a paid order waits as "Confirmed" until the time is up, then moves to "Being prepared" by itself. You can't send it before then, but **Start preparing now** on the order ends the wait at once. Orders you mark as paid from a draft never wait. Switching it off leaves orders already waiting as they are. How it works: `docs/operations.md`, "The customer's change window".

## Returns rules, gift options and product details

A product can be marked as not returnable (perishable, made to the customer's design, sealed for hygiene, or
your own reason), shown before payment and kept on the order. Checkout can offer "This is a gift" with a
message, a gift receipt and gift wrap at a price per market. Product pages can show details (attributes,
per variant too), questions and answers, food information with the 14 allergens, and PDF downloads. All off
or empty until set up: see `docs/returns-gifts-details.md`.

## Subscriptions

Any product can offer **Subscribe & save**: switch it on in the admin on the product's page, set the percentage off and the intervals customers choose from (every 2 weeks, every month, ...). Stripe Billing runs the schedule and charges the card; every paid renewal becomes an ordinary order in the admin.

- A cart can mix one-off items and subscriptions. With a subscription in it the customer must be signed in with a verified email; the first delivery is paid at checkout and the card is saved for renewals. Checkout then offers only ways to pay Stripe can charge again (cards, wallets, Link, SEPA Direct Debit; not Klarna): see [deploy.md](deploy.md#payment-methods).
- Subscribers skip the next delivery, pause, resume or cancel from their account. Owner and staff can pause, resume or cancel under Subscriptions in the admin; support can see them.
- **The price is fixed** for the life of a subscription, at the regular price less the subscribe & save % when it starts: a sale price applies to the first delivery only (the product page, cart and checkout then say what later deliveries cost), and later price changes or sales don't reach existing subscribers. **Discount codes** apply to the first order only.
- Pre-order, coming-soon and age-restricted products, and medicines, can't be subscribed to.
- Cancelling or fully refunding a subscription's first order cancels the subscription too (in Stripe as well; anything Stripe refuses shows in the exceptions queue).
- How it works, and what to set up in Stripe: [docs/operations.md](operations.md#subscriptions).

## Age-restricted products

Alcohol, tobacco and vapes can be sold, off in every market until `restricted` in `src/shop.config.ts` switches a category on where you are licensed. Products get a category (and, for alcohol, volume and strength); the shop adds an entry age gate, a date of birth and declaration at checkout, minimum unit pricing where a market has it (Ireland), "check ID on delivery" on parcels, and an optional age-verification provider. Stripe never takes these orders: they go to a restricted-goods payment provider or offline payment. Everything, including the legal caveats: [restricted-products.md](restricted-products.md).

## Medicines

Non-prescription medicines (general sale and pharmacy-only) can be sold, off in every market until `medicines` in `src/shop.config.ts` switches a category on where you are registered. Products get active ingredients, a pack size, warnings, a leaflet link, health questions and quantity limits; the shop blocks two products with the same ingredient in one order and the clash rules you define, checks limits per order and over time (by account, email and address), and sends pharmacy medicines and flagged answers to a pharmacist's review queue. Prescription-only medicines are refused. Everything, including the legal caveats: [medicines.md](medicines.md).

## Tax and money notes

These are assumptions built into the code. They are marked in the source, and they are yours to confirm.

- **Tax** is worked out from where the business is based (`seller.country` in `src/shop.config.ts`), the owner's answers in the admin under Settings, Tax (is the business registered for VAT, has it joined the EU One Stop Shop, does it have a UK VAT number) and what kind of thing each product is. Nobody types a rate, and the Tax page says in plain words what each country is charged, why, and what needs doing. [`docs/tax.md`](tax.md) has all of it, and what isn't done yet.
- **Rates** in `src/lib/tax/rates.ts` are the standard VAT rates for the EU and the UK and the lower rates for printed books, everyday food and children's clothes where a country has one. Where the shop has no rate on file it charges the standard rate and asks you to get the right one from your accountant.
- **EU sales** are charged the home country's VAT until your sales to other EU countries in a year pass the EU's €10,000 limit, or you say you have joined the One Stop Shop. After that the shop charges the buyer's country's rate. Click and collect orders are a sale in the point's country and don't count towards the limit (see `docs/delivery-dates.md`; check with your accountant).
- **UK sales** stay closed until you answer yes to "Do you have a UK VAT number?" (or `UK_VAT_REGISTERED` and `UK_VAT_NUMBER` are set), and orders over £135 are refused (see `src/lib/checkout/uk.ts`).
- **US sales** charge no sales tax; `src/lib/tax/us-nexus.ts` watches each state's threshold and warns in the exceptions queue and on the Tax page. The thresholds there need checking against each state.
- **Exchange rates** for the euro value of pound and dollar orders are fixed placeholders in `src/lib/checkout/fx.ts`. Replace them before a non-euro market takes real orders.

