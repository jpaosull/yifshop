# Delivery dates, click and collect, and capacity

For shops that make things to order or hand them over in person: a bakery, a florist, a maker. Customers can collect from one of your locations, choose the day (and time) their order is delivered or collected, and you can limit how much is due on one day. Everything here is off until you switch it on, so a shop that doesn't use it behaves exactly as before.

Code: `src/lib/collection` (collection points, and `readiness.ts` for what the admin shows), `src/lib/scheduling` (dates, slots, capacity, the Orders due list), `src/lib/checkout/fulfilment-options.ts` (what checkout offers). Migration `0021_dates_and_collection`.

## Click and collect

Any stock location can be a collection point. In the admin, **Settings → Click and collect** lists every location with its status (Off, Customers can collect, or Not offered) and what is missing, and **Set up** opens the location's **Click and collect** card. That card starts with a checklist of everything checkout needs (country, a fee in some market, stock at the location), then one form:

| Setting | What it does |
| --- | --- |
| Customers can collect here | Turns it on. The location must be active. Saving with this on also switches on **Sells online** and **Sends orders** for the location (a collection point sells its own stock online). |
| Country, State (US only) | The location's country and state, saved with this form (and the same as under Details). Collected orders are taxed there; a US collection point needs its state, and its orders count towards that state's sales tax threshold. When the location has no country, the form fills it in from the address for you to check. |
| Collection fee | Per market, typed in that market's currency (`1.50`, `€1.50`; `0` is free). Blank: collection isn't offered in that market. The location's country must also be one the market delivers to; the form says so when it isn't. |
| Opening hours | Free text, as customers read it ("Mon to Fri 9:00 to 17:00"). Shown at checkout, on the order page and in the ready email. |
| Collection instructions | What to do on arrival ("Ring the bell at the side door"). |
| Ready in (hours) | Roughly how long an order takes to prepare. Used with collection days: no collection day or time slot earlier than now plus this is offered. |

The checklist also counts product options of live products whose stock is counted but has nothing free at the location: a cart with one of them isn't offered collection there. Code: `src/lib/collection/readiness.ts`, which follows the same rules as `listCollectionPoints`.

At checkout the customer picks **Delivery** or **Collect** (and which point, when there are several). A point is only offered when it has every item in the cart available (on hand, less committed and held back). When collecting:

- No delivery address or delivery charge: the collection fee is the shipping line ("Collection" in the totals), and only a name and an optional phone are asked.
- The stock is reserved at that point only, under the inventory core's usual rules (`allocateOrder`), and the shipment is made from there.
- Tax is worked out for the point's country, the place of supply for goods collected. Goods handed over in a country are a domestic sale there, not a distance sale: in the EU the order is charged that country's standard rate (scheme `domestic`) from the first order, and is left out of the cross-border total that decides when OSS starts. A point in another EU country means registering for VAT there. A US collection order is stored with the point's state (`tax_region`), so the nexus watcher counts it in that state. Check with your accountant before taking collection orders at a point outside your home country.
- Age-restricted items, medicines and subscriptions can't be collected (their checks and renewals assume a delivery address); the cart says so and the customer chooses delivery.

After payment a collection order goes through the ordinary fulfilment flow, with collection words:

1. **Ready for collection** (the order page's Collection card, or `ship_order` in the MCP tools): everything is put in one shipment at the point, with no carrier or tracking. The order moves to `shipped` through `moveOrder` (shown as "Ready for collection" to staff, "Ready to collect" to the customer) and the customer is emailed the point's address, opening hours, instructions and their collection day.
2. **Collected** (or `mark_order_delivered`): the order moves to `delivered` ("Collected") and the return window starts.

Packing slips say **Collection** with the customer's name and phone instead of an address. No shipping label is made for a collection.

## Delivery and collection dates

Set in the admin under **Delivery dates**, per market and per method (delivery, and collection when a point takes orders in that market):

| Setting | What it does |
| --- | --- |
| Date at checkout | Not offered (the default), optional ("As soon as possible" is the default choice) or required. |
| Days | The days of the week you deliver or are open for collection. |
| Days' notice | 0 offers today, 1 tomorrow, and so on. A product can need more (its own **Days' notice**, on its page under "Dates and capacity"); the longest in the cart wins. |
| Cut-off time | After this time the earliest day moves one later: "order by 14:00 for tomorrow". |
| Book up to | How many days ahead a customer can choose. |
| Closed dates | Holidays, one per line as YYYY-MM-DD. |
| Most orders a day | Optional. A full day disappears from the picker. |
| Time slots | Optional, e.g. 09:00 to 12:00 and 13:00 to 17:00, each with its own most orders. With slots, choosing a day means choosing a time. Switch a slot off rather than deleting it. |

All times are in the shop's time zone, `timeZone` in `src/shop.config.ts`. Checkout shows only the days and times that are actually available for this cart; the server checks the choice again when Pay is pressed. The chosen day and time are stored on the order (`due_date`, `due_slot_*`) and shown in the confirmation email, the ready email, the customer's order page, the admin order page and the packing slip.

**When dates aren't offered**, even if the setting is "required":

- **Subscriptions**: renewals are made automatically by Stripe Billing and can't pick a day, so a cart with a subscription isn't offered dates and its orders (first and renewals) have none. A shop that needs dated subscription deliveries should agree them with the customer.
- **Pre-orders and backorders**: the goods aren't in stock yet, so no day can be promised. The order is sent when it is ready.

## Capacity

- **Most orders a day** and **most orders per slot**: per market and method, on the Delivery dates screen.
- **Most a day per product** ("20 celebration cakes a day"): on the product's page, or `dailyLimit` with `pnpm product add`. Counted in units of the product (all its options) due that day, in every market and method together.

Orders count against a day unless they are cancelled or refunded (an order awaiting a bank transfer counts). A full day or slot disappears from the picker. Capacity is checked again inside order creation, with the day locked (`pg_advisory_xact_lock`) so two orders for the last place are counted one after the other. The customer has already paid by then, so an order that went over is kept and an `over_capacity` exception asks a person to make room, agree another day with the customer, or cancel and refund it, the same approach as `over_limit` for purchase limits.

A payment that takes days to confirm (a bank debit, with `paymentMethods: "all"`) can clear after the chosen day has gone, or inside its notice. The order is still written, with a `due_date_passed` exception for a person to agree another day with the customer. Stripe can't switch slow methods off per cart once checkout has started, so a shop that takes dated orders is safest with `paymentMethods: "cards"` (the default).

## Orders due

**Orders due** in the admin lists orders with a date, by the day they are due, with a filter for delivery or collection and the collection point. Each day starts with the production list: how many of each product to make (or pick) for that day, less anything cancelled. **Print** gives a clean sheet for the kitchen or workshop. The MCP tool `orders_due` returns the same.

## For developers

- Rules are pure (`src/lib/scheduling/rules.ts`) and run in three places: the checkout page (`dueOptions`), Pay (`checkDueChoice` in `prepareCheckout`) and order creation (`planCapacity` in `insertOrderFromSnapshot`).
- The checkout form posts `fulfilment` (`delivery` or `collection`), `collectionPoint`, `dueDate` and `dueSlot`; `fulfilmentChoiceFromForm` reads them and the server decides.
- Admin changes are `MutationSpec`s in `src/lib/scheduling/admin.ts` (`schedule.save`, `schedule.slot`, `product.scheduling`, `location.collection`), audited like every other admin change.
