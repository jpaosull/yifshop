# Operations backend: inventory, fulfilment, returns, purchasing

Phase 1 (done) added the whole schema and the inventory core. Phase 2 builds fulfilment, returns and
purchasing on top of it **without schema changes**. This note is the contract.

Tables: `src/db/tables/{inventory,fulfilment,returns,purchasing}.ts`. Migrations: `drizzle/0004_operations.sql`
(generated) and `drizzle/0005_operations_triggers_and_data.sql` (triggers and the data migration).
Core: `src/lib/inventory` (import from `@/lib/inventory`). Tests: `test/inventory/*`.

## The model

- **Locations** (`locations`): name, address lines, country, `active`, `fulfils_orders` ("Sends orders": staff
  can send from it), `sells_online` (its stock counts towards what the website sells and checkout allocates
  from it; needs `fulfils_orders`; untick it for a shop floor or showroom), `priority` (lowest allocated
  first), `is_default` (exactly one; it must be active, send orders and sell online). Never deleted.
- **Levels** (`inventory_levels`, one row per variant x location): `on_hand` (physically there),
  `committed` (promised to unshipped order lines) and `held_back` (safety stock kept from sale there: the
  shop floor, a damaged-box buffer, gifts). All >= 0. `committed` can exceed `on_hand` only after a count or
  write-off found fewer units than promised; that location then adds 0 to available. Held-back units are
  still on hand in the ledger and stock screens; changing the figure (`setHeldBack`, the "Hold back" tab of
  the stock dialog, the bulk editor's "held back" columns, the `set_held_back` MCP tool) is audited but is not
  a stock movement.
- **Available to sell** for a variant = sum over active locations that sell online of
  `max(on_hand - committed - held_back, 0)`. One SQL definition: `shop_inventory_available(variant_id)`.
  Automatic allocation (`allocateOrder`) uses only that too; staff may still ship or transfer held-back units
  by hand.
- **`product_variants.stock`** stays, as a cache of available to sell (null = not tracked). The core refreshes it
  in the same transaction as every change. The storefront, cart and checkout keep reading it unchanged. A
  direct write to it (seed, old code, tests) is turned by a trigger into a `count` at the default location
  (keeping its held-back units) so levels, ledger and cache always agree.
- **Ledger** (`stock_movements`, append-only by trigger): one row per change to one level, with deltas,
  levels after, reason, reference (type + id), order line, unit cost snapshot, actor and note. The sum of a
  pair's movements always equals its level (checked by `test/inventory/ledger.test.ts`).
- **Allocations** (`order_line_allocations`): units of a line committed at each location. Per line:
  sum(allocations) = committed now; `order_lines.stock_taken` = committed now + shipped from stock.
- **Order lines** gained `quantity_fulfilled` (kept by triggers from fulfilment lines),
  `quantity_cancelled` and `quantity_returned`, with checks
  `quantity_fulfilled + quantity_cancelled <= quantity` and `quantity_returned <= quantity_fulfilled`.
- **Costs**: `product_variants.cost_minor` is the weighted-average unit cost, in the variant's
  `cost_currency` (the shop's books currency; the seed uses EUR). Costs are never converted: a receipt in
  another currency must be entered in the variant's cost currency.

### Order status

New status `partially_shipped` ("Partly sent"). Transitions added: `processing -> partially_shipped`,
`partially_shipped -> shipped | refunded | exception`, `exception -> partially_shipped`. Existing transitions
are unchanged. An order is `shipped` when every line is fulfilled or cancelled. `orders.delivered_at` is set
when the whole order is delivered and starts the return window (`shop.returnWindowDays`, 30 by default).
Status only changes through `moveOrder` (`src/lib/orders/status.ts`) as before.

### The customer's change window

The owner can give customers a few minutes after paying to fix their delivery details or cancel the order
themselves (Settings, **Orders** in the admin: Off, 15, 30 or 60 minutes; permission `settings:write`, owner
only, audited as `settings.change_window`). It is **off by default**: a paid order goes from `paid` straight to
`processing` (after any checks, such as an age check, in `awaiting_checks`). The value is stored in the
`shop_settings` table (one row per setting, `src/lib/settings/store.ts`) and read through
`getChangeWindowMinutes` (`src/lib/orders/change-window.ts`); `holdMinutes` in `src/shop.config.ts` is the
default while nothing is saved (0 in the template).

While it is on, `startFulfilment` moves a paid order `paid -> held` with `hold_until`, and the `orders` job (or
opening the orders screens) moves it on to `processing` when the window ends (`releaseDueOrders`). A held order
("Confirmed") can't be sent: its admin page says until when the customer can change it, the shipment forms
say why they are waiting, and **Start preparing now** (`order.start_preparing`, `orders:update`) moves it
`held -> processing` at once. Orders staff mark as paid from a draft and subscription renewals never wait in
the window (`startFulfilment(..., { hold: false })`). Changing the setting leaves orders already held as they
are. The product page, cart, checkout, confirmation page and email, the returns policy and the public API's
`changeOrderMinutes` all follow the setting, so nothing promises a window the shop doesn't give.

## Inventory core API (`@/lib/inventory`)

All functions take an open transaction (`tx`) and an `AuditActor`; they lock variant rows first (in id
order), so concurrent calls can't oversell. They throw `InventoryError` (a `UserError`, so admin actions show
the message) when a rule is broken.

### Lock order

Every transaction that changes stock takes its row locks in this order, so two of them can't wait on each
other in a circle (deadlock):

1. **The order row** (`SELECT ... FOR UPDATE`), when the change belongs to an order: fulfilment
   (`lockOrder`), cancelling, refunds (`sendRefund`, `retryRefund`, the `charge.refunded` webhook), and return
   receipt and refund (`lockReturnAndOrder`: the order, then the return). Then the order's own rows that
   aren't stock: the fulfilment, the return, the payment.
2. **Every variant the change will touch, at once, in id order** (`lockVariants`), before the first stock
   movement and before any order line is written. A function that works line by line (`fulfilLine`,
   `restockReturn`, `releaseLine`) locks its variant again, which is free once held; the caller must have
   locked the whole set first: `sendLocked`, `sendPendingShipments`, `sendRemainingUnits`, `createShipment`,
   `stopFulfilment` and `receiveReturn` do.
3. **Order lines**, directly (stock_taken, quantity_cancelled, quantity_returned) or through a trigger
   (inserting `fulfilment_lines`, cancelling a fulfilment). Inventory levels are locked inside
   `applyMovement`, under their variant's lock.

Changes not tied to one order (counts, adjustments, transfers, receipts, `stopTracking`) start at step 2. A
lock is never taken on an order after a variant. `test/inventory/concurrency.test.ts` sends two shipments,
and a shipment beside a return receipt, over the same variants in opposite line order.

```ts
// Orders
allocateOrder(tx, orderId, actor): Promise<LineAllocation[]>   // commit what each line still needs; idempotent
releaseOrder(tx, orderId, actor, note?): Promise<number>        // cancel: release every unshipped commitment
releaseLine(tx, { orderLineId, quantity?, actor, note? }): Promise<number>
moveAllocation(tx, { orderLineId, fromLocationId, toLocationId, quantity, actor, note? })
fulfilLine(tx, { orderLineId, locationId, quantity, fulfilmentId, actor })  // movement `fulfil`
lineAllocations(tx, orderLineIds)

// Stock
adjustStock(tx, { variantId, locationId, delta, reason?: "adjustment" | "write_off", note, actor })
countStock(tx, { variantId, locationId, counted, note?, actor })
setAvailable(tx, { variantId, available, actor, note? })   // the catalogue's single stock figure
stopTracking(tx, variantId, actor?)   // releases every open commitment of it first (ledger rows), then stops counting
receiveStock(tx, { variantId, locationId, quantity, unitCostMinor, currency, reference, actor, note? })
  // movement `po_receive` + weighted-average cost over on hand everywhere plus units in transit (sent,
  // not yet received transfers); returns { tracked, movementId, costBefore, costAfter }
restockReturn(tx, { variantId, locationId, quantity, returnId, orderLineId, actor, note? })
weightedAverageCost({ currentCostMinor, onHand, receivedQuantity, receivedUnitCostMinor })  // pure

// Transfers
createTransfer(tx, { fromLocationId, toLocationId, lines: [{ variantId, quantity }], note?, actor })
sendTransfer(tx, transferId, actor)          // draft -> in_transit, `transfer_out` at origin (free stock only)
receiveTransfer(tx, transferId, actor, received?: Record<lineId, qty>)  // -> received, `transfer_in`
cancelTransfer(tx, transferId, actor)        // draft, or in_transit (units come back to origin)

// Locations
createLocation(tx, input), updateLocation(tx, id, input), setDefaultLocation(tx, id),
ensureDefaultLocation(db, shop.seller), listLocations(db), defaultLocationId(tx)

// Reads
availableToSell(db, variantIds): Map<variantId, number | null>
variantLevels(db, variantId), locationLevels(db, locationId), listMovements(db, { variantId?, locationId?, before? }),
lowStock(db)   // tracked variants with available <= reorder_point, plus units on open POs
listTransfers(db), getTransfer(db, id)

// Lower level, for new kinds of movement
lockVariants(tx, ids), lockVariant(tx, id), applyMovement(tx, movement), readLevel(tx, v, l), refreshStockCache(tx, v)
```

Admin `MutationSpec`s in `src/lib/inventory/admin.ts` (permission `inventory:manage`, audited):
`location.create`, `location.update`, `location.set_default`, `stock.adjust`, `stock.count`,
`variant.reorder`, `transfer.create`, `transfer.send`, `transfer.receive`, `transfer.cancel`.

Permissions (`src/lib/auth/admin/roles.ts`): `inventory:read` (owner, staff, support), `inventory:manage`
(owner, staff), `returns:read` and `returns:manage` (owner, staff, support), `purchasing:read` and
`purchasing:manage` (owner, staff). Nav entries (`ADMIN_SECTIONS`) are added by whoever builds each screen.

Already wired: checkout (`insertOrderFromSnapshot`) calls `allocateOrder`; cancel (admin and guest hold)
calls `returnToStock` -> `releaseOrder`; the catalogue's stock field calls `setAvailable` / `stopTracking`;
the admin "Mark as shipped" / "Mark as delivered" run `shipEverything` / `deliverEverything`
(`src/lib/fulfilment`), which send through shipments and move the order with `moveOrder`. Cancelling an
order or refunding it in full (admin, offline, or a `charge.refunded` webhook covering the whole charge)
calls `stopFulfilment`: pending shipments are cancelled and every unsent commitment released.

## Phase 2 contracts

### Fulfilment (partial shipments)

Tables: `fulfilments` (order, location, status `pending | shipped | delivered | cancelled`, carrier,
tracking, timestamps), `fulfilment_lines` (order line, quantity).

1. **Create** a shipment from chosen lines and quantities at a location: insert `fulfilments` (`pending`) and
   its `fulfilment_lines`. The trigger adds to `order_lines.quantity_fulfilled` and the check refuses more than
   `quantity - quantity_cancelled`; the trigger also refuses a line from another order. Lines are never
   updated or deleted: to change a pending shipment, cancel it and make a new one.
2. **Mark shipped** (lock the order first): set status `shipped`, `shipped_at`, carrier, tracking; call
   `fulfilLine(tx, { orderLineId, locationId: fulfilment.locationId, quantity, fulfilmentId, actor })` for
   every line (it moves or makes the commitment at that location when needed, and fails if the units aren't
   free there; untracked variants are a no-op). Then move the order with `moveOrder`: to `shipped` when every
   line has `quantity_fulfilled + quantity_cancelled = quantity` and all its fulfilments are shipped, else to
   `partially_shipped`. Set `orders.shipped_at` on the first shipment. Send the shipped email per shipment.
3. **Cancel a pending shipment**: set status `cancelled` (the trigger gives the units back to the line). A
   shipped one can't be cancelled (trigger); that is a return.
4. **Cancel unsent units of a line** (e.g. never back in stock): `releaseLine(tx, { orderLineId, quantity })`
   and raise `order_lines.quantity_cancelled`; refund through the existing refund path.
5. **Mark delivered** per fulfilment; when every non-cancelled shipment is delivered and the order is
   `shipped`, move it to `delivered` with `deliveredAt`.
6. **Collection orders** (click and collect, `docs/delivery-dates.md`) use the same steps: every shipment is
   made at the order's collection point (`orders.collection_location_id`; allocation and `createShipment` keep
   to it), "shipped" means ready for collection (no carrier or tracking; the ready email replaces the shipped
   one) and "delivered" means collected. No shipping label is made for them.
7. The logic lives in `src/lib/fulfilment/core.ts` (`shipEverything`, `deliverEverything`, `stopFulfilment`, ...);
   `orderActionsFor` offers `ship` for `processing` and `partially_shipped`. `startFulfilment` in `create-from-payment.ts` remains the supplier hand-off point.

### Shipping labels

Two kinds, both from a shipment on the order screen (and in bulk from the fulfilment queue).

**Address labels** (no setup). `GET /admin/fulfilment/<shipment id>/label` and
`GET /admin/fulfilment/labels?ids=a,b,c` (or `?order=<order id>`, repeated or comma separated: every pending
shipment of those orders; the queue's "Print labels for selected" sends this) return a standalone print page
(route handlers, like the purchase order print view, with the request's CSP nonce on the inline style and
script; every value escaped). One label per page: `@page` 4 x 6 in by default (thermal printers), `?size=a6`,
or `?size=a4` (the label in the top-left quarter, for sticker sheets). FROM is the shipment's location address
(else the default location's, else `shop.seller.address`); TO is the order's shipping address, large, with the
phone if there is one; then order number, "Parcel x of y" (shipments not cancelled), item count, ship date,
weight when every item has one, carrier and tracking, and a Code 128 (set B) barcode of `<order number>-<n>`
(n = the shipment's place among all the order's shipments, so it never changes). The barcode is drawn by
`src/lib/fulfilment/barcode.ts` (no dependency). Data and HTML: `src/lib/fulfilment/label.ts`. Permission
`orders:read`, as the packing slip.

**Carrier labels** (off until set up). `SHIPPING_LABEL_PROVIDER` = `none` (default) | `fake` (made-up labels
for local work and tests; refused in production) | a real provider once added, with `SHIPPING_LABEL_API_KEY`
(both read in `src/lib/security/env.ts`). Code: `src/lib/shipping-labels` (`types.ts` the `LabelProvider`
interface, `fake.ts`, `registry.ts`, `core.ts`). Table `shipping_labels` (migration `0006`): shipment,
provider, idempotency key, status `pending | bought | voided`, service, weight, the provider's label id,
carrier, tracking, the label (an https link at the provider, or the file's bytes and content type), cost and
currency, who and when. At most one live (pending or bought) label per shipment (partial unique index).

- **Weight**: `product_variants.weight_grams` (nullable, set in the catalogue's variant form). A shipment
  weighs the sum of its items when every item has a weight, else `shop.parcel.weightGrams`; dimensions are
  always `shop.parcel`. Staff can change the weight when buying.
- **Age-restricted items** (alcohol, tobacco, nicotine): the shipment is bought with `ageCheck` set on the
  `LabelShipment`, and an adapter must buy the carrier's adult-signature / ID-on-delivery service or refuse.
  Address labels and packing slips print "Age-restricted: check ID / adult signature on delivery", and the
  Fulfilment queue marks the order. See `docs/restricted-products.md`.
- **Buy** (`label.buy`, `orders:update`, audited): only for a pending shipment. Same shape as refunds: the
  mutation locks the order and shipment and records a `pending` row whose key `label:<row id>` never changes;
  after the commit `completeLabelPurchase` calls `provider.buy` with that key. Bought: the row is filled in,
  the pending shipment gets the carrier and tracking (it is not marked shipped; "Mark shipped" sends them on),
  and a `label.bought` audit row is written. A definite refusal (`LabelProviderError`, not `ambiguous`): the
  row is deleted and staff can try again. No clear answer (timeout, 5xx): the row stays `pending`, the order
  screen shows "Label purchase not confirmed" and "Send again" reuses the row's key, service and weight, so
  the provider returns the label it may have made instead of a second one.
- **Void** (`label.void`, `orders:update`, audited): a bought label whose shipment hasn't left (pending or
  cancelled). The provider is asked inside the transaction; if it refuses nothing changes. The shipment's
  carrier and tracking are cleared when they came from that label.
- **Print**: `GET /admin/fulfilment/<shipment id>/carrier-label` redirects to the provider's link or serves the
  stored file (PDF or PNG inline, anything else as a download).

**Adding a real provider** (Sendcloud, Shippo, EasyPost, a carrier's own API): write
`src/lib/shipping-labels/<name>.ts` exporting a factory that returns a `LabelProvider`, and add a `case` for
it in `registry.ts` (read the key with `env.shippingLabelApiKey()`; throw if it is missing). The adapter:

- `quote(shipment)`: map `from`/`to`/`parcels` to the provider's shipment and return its rates. Shippo:
  `POST /shipments` then the `rates` (`object_id` as `rateId`, `servicelevel.token` as `service`). EasyPost:
  `POST /shipments`, `rates[]` (`id`, `carrier`, `service`, `rate` in major units: convert with
  `src/lib/money`, never floats). Sendcloud: `GET /shipping-products` or `/shipping_methods` for the
  addresses and weight. Many providers prefer the sender address saved in the account; `from.lines` are the
  location's free-form lines.
- `buy({ service, rateId, shipment, idempotencyKey })`: buy and return `providerLabelId`, carrier, service,
  tracking number and https tracking URL, the label (`labelUrl`, or `label: { contentType, data }`) and cost
  in minor units. **Idempotency is required**: send `idempotencyKey` as the request's `Idempotency-Key` header
  (EasyPost and Shippo accept one) and/or as the shipment's external reference (Sendcloud `external_reference`,
  Shippo `metadata`), and look it up before creating when the provider has no idempotency header. Quotes
  expire, so re-quote by `service` when a `rateId` is refused.
- `void(providerLabelId)`: Shippo `POST /refunds`, EasyPost `POST /shipments/:id/refund`, Sendcloud
  `POST /parcels/:id/cancel`. Treat "already voided" as success.
- Errors: throw `new LabelProviderError(message)` for a definite refusal (4xx with a reason) and
  `new LabelProviderError(message, true)` when the outcome is unknown (network error, timeout, 5xx). Anything
  else thrown counts as unknown too.
- Tests use `FakeLabelProvider` only; never call a real provider from a test. A live check, if wanted, goes in
  a `*.live.test.ts` (skipped unless `LIVE=1`).

### Returns (RMA)

Tables: `returns` (number from `return_number_seq`, formatted `${shop.orderPrefix}-R<n>`; order, customer,
status, `initiated_by` customer|staff, reason, notes, `refund_id`, `refund_amount_minor` + `currency`, dates),
`return_lines` (order line, quantity, reason, `quantity_received`, condition, disposition restock|write_off,
`restock_location_id`), `return_status_log` (append-only by trigger).

- **Customer request** (signed-in customer, scoped to their order, or the guest token for that order): only
  for a `delivered` order within `shop.returnWindowDays` of `orders.delivered_at`, for units with
  `sent - quantity_returned - (units on other open returns)` left, where `sent` counts only shipments that
  have left (`shipped` or `delivered`; `sentUnits` in `src/lib/returns/core.ts`). `quantity_fulfilled` also
  counts pending shipments, so returns never use it. Status `requested`.
- **Staff create**: any order with sent units, any time (`initiated_by = staff`, `created_by_admin_id`).
- Statuses: `requested -> approved | rejected | cancelled`; `approved -> received | cancelled`;
  `received -> refunded | closed`; `refunded -> closed`. Every change writes `return_status_log` and the audit
  log, input validated with zod, admin changes as `MutationSpec`s (`returns:manage`).
- **Receive**: per line set `quantity_received`, condition, disposition (and `restock_location_id` for
  restock). For restock call `restockReturn(tx, { variantId, locationId, quantity, returnId, orderLineId,
  actor })` (movement `return_restock`). For write-off: no stock movement (the unit never re-entered stock).
  Add the received units to `order_lines.quantity_returned` (the check keeps it <= fulfilled).
- **Refund**: record with the existing `recordRefundIntent` / `sendRefund` (`src/lib/admin-data/orders.ts`),
  store the refund id on `returns.refund_id`, move the return to `refunded`. A full refund moves the order to
  `refunded` through the existing paths. The suggested amount counts units already paid back on any other
  return with a refund recorded or that reached `refunded` (closed since included).
- **Refund idempotency**: a refund's Stripe idempotency key is derived from its `refunds` row id
  (`admin-refund:<id>`). When Stripe refuses (`PaymentGatewayError`, not `ambiguous`) the row is deleted (the
  return's link clears) and it can be recorded again. When the outcome is unknown (timeout, connection
  dropped, Stripe 5xx) the row stays with no `stripe_refund_id`, still counting against the payment, and an
  exception is queued; "Send again" (`retryRefund` on the order, `retryReturnRefund` on the return) sends the
  same row with the same key, so Stripe returns the refund it may already have made.

### Purchasing

Tables: `suppliers`, `supplier_variants` (supplier SKU, usual unit cost), `purchase_orders` (number from
`purchase_order_number_seq`, formatted `PO-<n>`; supplier, destination location, currency, status
`draft | ordered | partially_received | received | cancelled`, expected date, notes),
`purchase_order_lines` (variant, `quantity_ordered`, `quantity_received`, `unit_cost_minor` in the PO
currency), `purchase_order_receipts` + `purchase_order_receipt_lines` (one receipt per delivery, with the
unit cost used and its `cost_currency`).

- `draft -> ordered -> partially_received -> received`, `draft | ordered -> cancelled` (only before anything
  arrived). Lines are edited only in `draft`.
- **Receive** (one transaction, lock the PO): insert a receipt and its lines; for each line call
  `receiveStock(tx, { variantId, locationId: receipt.locationId, quantity, unitCostMinor, currency,
  reference: { type: "po_receipt", id: receiptId }, actor })`. Pass the PO line's unit cost when the PO
  currency equals the variant's cost currency (or the variant has no cost yet); otherwise ask staff for the
  unit cost in the variant's cost currency. `receiveStock` refuses a currency mismatch. Add to
  `purchase_order_lines.quantity_received`; move the PO to `partially_received` or `received`.
- Received stock becomes available to sell immediately. Orders left short by an oversell can then be filled
  with `allocateOrder(tx, orderId, actor)` (idempotent).
- **Reorder**: `lowStock(db)` lists what is at or below `reorder_point`, with `incoming` from open POs;
  `reorder_quantity` and `supplier_variants` suggest the PO lines.

## Migration of existing data

`0005` creates "Main location" (default, priority 0; the seed fills its address from `shop.seller`). For each
tracked variant: `committed` = sum of `stock_taken` on orders not yet sent (`awaiting_payment`, `paid`,
`held`, `processing`, or `exception` with no `shipped` entry in the status log), `on_hand = stock +
committed`, one `opening_balance` movement, and an allocation for each of those lines. So available to sell
equals the old stock figure exactly. Orders that were sent (`shipped`/`delivered`, or a `shipped` log entry)
get one fulfilment at the default location with every line in full (`quantity_fulfilled = quantity`), no stock
movement (the old figure already excluded those units). Cancelled orders took nothing; refunded-before-sending
orders keep their `stock_taken` without an allocation (the old code never put those units back either).

A full refund of an unsent order (any path, including a refund made in the Stripe dashboard) cancels its
pending shipments and releases its commitments (`stopFulfilment`). A partial refund releases nothing.

## Subscriptions

Subscribe & save, with **Stripe Billing** running the schedule and taking the money; the shop turns every
paid renewal into an ordinary order. Tables: `src/db/tables/subscriptions.ts`. Code: `src/lib/subscriptions`
(`plan.ts` pure rules, `core.ts` recording, starting and changing, `renewal.ts` renewal orders,
`events.ts`/`webhook.ts` Stripe events, `customer.ts` self-service, `admin.ts` staff screens and
`MutationSpec`s). Tests: `test/subscriptions/*` (fake gateway only; never Stripe).

### The model

- **Per product** (`product_subscription_settings`): on/off, % off in basis points (`discount_bp`, up to 90%) and
  the intervals offered (`[{ unit: "week" | "month", count }]`). Only a product whose availability is
  `available` can be subscribed to: a pre-order or coming-soon product has no offer (`getSubscribeOffers`, read
  by the product page, adding to the cart, pricing the cart and renewals).
- **Price**: the first delivery is the product's effective price (sale included, `src/lib/catalog/pricing.ts`)
  less that %, rounded half-up (`subscribePriceMinor`). Every renewal is the **regular** price less that %,
  worked out when the cart is priced (`subscription.renewalUnitPriceMinor` on the quote line) and fixed in
  Stripe: a sale price applies to the first delivery only. When the two differ, the product page, cart and
  checkout say so ("Sale price on this delivery, then €70.20 every month", `renewalPhrase`). The sale saving
  shown on a subscription line is the was-price less the sale price only
  (`unitPriceBeforeSubscribeMinor` on the quote line and `order_lines.unit_price_before_subscribe_minor`); the
  subscribe % isn't counted as a sale saving.
- **One subscription per subscribed order line** (`subscriptions`): customer, address, variant, quantity,
  personalisation and field snapshots, interval, unit price (the renewal price above), delivery charge (`shipping_minor`) and, in
  exclusive markets, the tax added per renewal (`tax_minor`); Stripe customer and subscription ids; status
  `pending | active | paused | past_due | canceled | failed`; next renewal date.
- **Orders it produced** (`subscription_orders`): the first order (`kind = first`) and each renewal
  (`kind = renewal`, unique `stripe_invoice_id`).
- `stripe_customers` (one Stripe Customer per shop customer) and `stripe_products` (one Stripe Product per shop
  product, plus `delivery` and `tax`) are made on first use and kept.

### First order

1. A cart with any subscription line needs a signed-in customer with a verified email (the cart and checkout
   say so and link to sign-in). One-off and subscription lines can be mixed.
2. The checkout PaymentIntent for the whole cart is created on the customer's Stripe Customer
   (`ensureStripeCustomer`) with `setup_future_usage: "off_session"`, so the card is saved for renewals. The
   first delivery of each subscription is paid in that checkout at the subscribed price. If the cart loses its
   subscription lines before paying, the open PaymentIntent is updated with `setup_future_usage: ""` (unset),
   so the card isn't kept.
3. Inside the order transaction, `recordSubscriptionsForOrder` writes a `pending` row per subscribed line,
   linked to the order. The renewal's delivery charge is the rate for the chosen method **for that line on its
   own** (free only if the line's own items reach the free-delivery threshold: at checkout delivery may have
   been free because of the rest of the cart). Exclusive markets (US) also store the tax per renewal, worked out
   by the shop's tax code.
4. After the commit, `startOrderSubscriptions` creates each one in Stripe: `price_data` items on the lazily made
   Products (the line at its unit price x quantity, a "Delivery" item when delivery is charged, a "Sales tax"
   item when tax is added on top), `recurring` week/month with `interval_count`, `trial_end` = one interval
   after the order (so Stripe doesn't bill the delivery already paid), `proration_behavior: none`,
   `default_payment_method` from the PaymentIntent, metadata `shopSubscriptionId`, `orderId`, `orderLineId`.
   Idempotency key `sub-create:<order line id>:<refusals so far>`.
   - Stripe refuses (`PaymentGatewayError`, not ambiguous): status `failed`, exception
     `subscription_failed`. The order stands (it is paid).
   - No clear answer: stays `pending`, exception `subscription_not_started`. "Start in Stripe again" in the
     admin first looks for a subscription Stripe may already have made (by metadata), then sends the same key.
   - Started: status `active`, "subscription started" email (once: only the call that moved it from pending
     sends it).
   - The webhook and the return page both call `fulfilPayment`; when the order already exists (a replay), the
     order's still-pending subscriptions are started then, so one whose start never ran (the process stopped
     after the commit) starts on the next delivery of the event.
   - A subscription still `pending` 10 minutes after its order (`STALLED_START_MINUTES`) is raised as
     `subscription_not_started` by `flagStalledSubscriptions`. The admin Subscriptions list and the Exceptions
     page run it when they load, and the scheduled `subscriptions` job (see "Scheduled jobs") starts them again
     first and then runs it.

### Renewals

`invoice.paid` with `billing_reason = subscription_cycle` (the end of the trial and every period after) calls
`createRenewalOrder`, once per invoice (checked before and under the subscription's lock):

- A `payments` row (key `invoice:<id>`, the invoice's PaymentIntent from `invoicePaymentIntentId`, so refunds
  and `charge.refunded` work as for any order).
- The quote is built by `buildQuote` from the subscription (fixed unit price, fixed delivery, no discount
  code), so the tax breakdown is the shop's own (EU: OSS rate of the day). If Stripe's `amount_paid` differs,
  the order is still made and `renewal_amount_mismatch` is raised.
- `insertOrderFromSnapshot` writes the order, lines, tax lines and commits stock through `allocateOrder` (short:
  the order stands and `oversold` is queued, unless the line was sold as a backorder when it was priced; a
  backorder variant that ran short between Pay and the order still raises it). `startFulfilment(..., { hold: false })` moves it
  `paid -> processing` with `moveOrder` (no hold window: nobody placed it just now; the supplier hand-off is
  the same function). The ordinary order confirmation email is sent.
- The money was taken, so the order is always made; but if the product is no longer live, the variant is
  no longer sold, the product no longer offers subscriptions on that interval (or is now a pre-order), or the
  subscription is cancelled in the shop, `renewal_needs_check` is raised for staff to send or refund it.
- `$0` invoices from creating the subscription or skipping (`subscription_create`, `subscription_update`)
  are ignored.

`invoice.payment_failed`: `past_due`, `last_invoice_url` = Stripe's hosted invoice page; the customer is emailed
the link on the first failed attempt (Stripe's Smart Retries try again; the account page shows "Pay now").
`customer.subscription.updated` / `.deleted` (and `.paused` / `.resumed`): the subscription is fetched from
Stripe (events can arrive out of order) and its status and next renewal date copied (`applyGatewayState`); a
cancellation made outside the shop emails the customer. A subscription cancelled in the shop never comes back
from an event: it stays `canceled`, and if Stripe still has it running it is cancelled in Stripe again
(`recancelInStripe`); if Stripe refuses or doesn't answer, `subscription_still_running` is raised.

### A cancelled or refunded first order

A subscription's first order that will never be sent takes the subscription with it. The hook is
`stopFulfilment` (`src/lib/fulfilment/core.ts`), which every such path already goes through: the customer
cancelling in the hold window, staff cancelling, a full refund from the admin (card or offline), and a full
refund made in the Stripe dashboard (`charge.refunded`). Inside the order's transaction,
`stopOrderSubscriptions` (`src/lib/subscriptions/stop.ts`) marks every live subscription whose first order it is
as `canceled`; one that exists in Stripe (or may, after a start with no clear answer) also gets an open
`subscription_cancel_needed` exception in that transaction. After the commit, `cancelStoppedSubscriptions`
cancels each in Stripe (one Stripe may have made is found by metadata), resolves the exception and emails the
subscriber; if Stripe refuses or doesn't answer, the exception stays open with the reason. A pending one that
never reached Stripe is simply cancelled: `startSubscription` won't start it (and cancels anything Stripe makes
while it is being asked). A partial refund changes nothing.

### Self-service and staff changes

Each change goes to Stripe first, with the subscription row locked, then the row is saved from Stripe's answer
and an audit row written (customer actor in the account; `MutationSpec` in the admin, permission
`subscriptions:manage`). The idempotency key is `sub-<action>:<id>:<row updated_at>`, so pressing again after
Stripe didn't answer repeats the same request.

| Action | Stripe call | Effect |
| --- | --- | --- |
| Skip next delivery | `trial_end` = next renewal + one interval, no proration. The next renewal is the row's date while it is still ahead, else Stripe's (`retrieveSubscription`: a renewal whose `invoice.paid` hasn't arrived yet leaves the row's date in the past) | Stripe makes no invoice until then and restarts the cycle from it. Chosen over `pause_collection.resumes_at` because it moves the date exactly, makes no voided invoice and leaves pausing free for pause. |
| Pause | `pause_collection: { behavior: "void" }` | Renewals that fall due are voided: nothing charged or sent. |
| Resume | `pause_collection: ""` | Renewals continue at the end of the current period. |
| Cancel | `DELETE /subscriptions/:id` (`prorate: false`, `invoice_now: false`) | No more renewals; nothing already paid is refunded. |

Emails: started, skipped, paused, resumed, cancelled, payment failed (`src/lib/subscriptions/emails.ts`);
renewals get the order confirmation. A failed email is queued as an exception and never undoes the change.

Settings per product are on the admin product page ("Subscribe & save" card, `catalogue:write`, audited as
`product.subscription_settings`); they apply to new subscribers only. Offline payment (bank transfer) refuses a
cart with a subscription: renewals need a saved card. Deleting an account first cancels its subscriptions (and is
refused if Stripe can't be reached); staff can't delete a customer with a running subscription.

Admin: Subscriptions (list with status tabs, detail with customer, item, price, next renewal, its orders and a
Stripe dashboard link); renewal orders are marked as such on the order list and order page. Permissions
`subscriptions:read` (owner, staff, support) and `subscriptions:manage` (owner, staff, like inventory and
purchasing: support can look but not change).

### Trade-offs

- **Prices are fixed in Stripe** for the life of the subscription, at the regular price less the subscribe %
  when it started: a sale at sign-up applies to the first delivery only, and a later price change or sale
  doesn't reach existing subscribers. To change one, cancel and subscribe again (or edit it in Stripe, which
  raises `renewal_amount_mismatch` on the next renewal for staff to check).
- **Month-end drift**: setting `trial_end` (at the start, and on every skip) resets Stripe's billing anchor
  to that moment. A monthly subscription started on the 31st renews on 28 (or 29) February and then stays on
  the 28th: Stripe keeps the new anchor's day of the month rather than going back to the 31st.
- **Discount codes** apply to the first order only.
- **US tax** is a fixed "Sales tax" item worked out when the subscription starts (0 today: the US calculator is
  a placeholder). When real rates arrive, existing US subscriptions keep the old figure until changed.

### Stripe setup

Webhook events to enable, besides the checkout ones: `invoice.paid`, `invoice.payment_failed`,
`customer.subscription.updated`, `customer.subscription.deleted` (optionally `customer.subscription.paused` and
`.resumed`). In Billing settings: turn on Smart Retries and set "if all retries fail" to cancel the subscription
(the shop then shows it cancelled and emails the customer); Stripe's own customer emails can stay off, the shop
sends its own.

## Customers and orders staff create

For a customer who orders by phone, email or in person. Code: `src/lib/admin-data/customer-accounts.ts` and `src/lib/admin-data/drafts.ts`; screens under `/admin/customers` and `/admin/orders/drafts`. Tests: `test/admin/customers.test.ts`, `test/checkout/draft-orders.test.ts`.

### Adding and editing a customer

**Add customer** on the Customers list makes an ordinary customer account (the same `customers` row a sign-up makes, unverified until they first sign in) plus a `customer_profiles` row with what staff hold: phone, a default delivery address checked like a checkout address for its market, and a private staff note. One account per email, whatever its case. Ticking "The customer asked to be subscribed" starts the newsletter's double opt-in with the source `staff_recorded` (they still confirm from the email; staff never subscribe anyone). "Email them an invitation" (off by default) sends a short email pointing to the sign-in page. Staff can edit the same fields on the customer page; the email only until the customer has signed in with it (a verified email, a session or a linked Google or Apple sign-in). When a customer staff added first signs in with the email proven, their earlier guest orders are attached to the account, as at sign-up. The audit log records which fields changed, never their values. The customer's data export includes the profile and any unfinished drafts, and erasure deletes both, except a draft that became an order (erased as an order) and one whose cart is in use (a payment going through, or the customer opened its payment link), which is left to the normal cart lifetime. Erasure also clears the description (the reason) of their drafts' staff discount codes.

Permissions: `customers:create`, `customers:update` (owner, staff, support).

### Draft orders

**Create order** (Orders list, or a customer's page) starts a draft: a market, then an existing customer or a guest email and name. A guest email that matches an account stays a guest order (an email typed in proves nothing); the account's owner gets it when they sign in. Only choosing the customer links the order to the account. A draft owns an ordinary server-side cart, so everything is the shop's own checkout code: items are added through `addLine` (personalised fields, stock, purchase limits, module checks), prices come from `getEffectivePrices`, and the totals, tax, delivery, collection, dates and capacity, gift options and discount codes from `priceCart` and `prepareCheckout`. Staff never type a unit price. Drafts are listed on the **Drafts** tab until finished or deleted; one untouched for 30 days is cleared with its cart.

A **staff discount** (percent or amount off, with a reason; needs `discounts:write`) is a single-use discount code that only works on that draft's cart (`discounts.cart_id`), so it is priced, shown on the order and redeemed like any code, and stays out of the Discounts list. An order takes one discount: a code the customer gave, or a staff discount. What it takes off when it is set is its cap (`discounts.max_amount_minor`; for a percentage, worked out on the draft's items then), so items added later, by staff or by the customer in the cart the link opened, never make it bigger; replace it to work it out again. When someone without `discounts:write` changes the items, the staff discount comes off and the draft says so. The reason is shown on the draft but kept out of the audit log (only that one was given), and the form asks for no personal details in it.

Finishing a draft:

- **Send a payment link** (`orders:create`): the draft's email, address, delivery option and discount are put on the cart and a cart link (`src/lib/cart/link.ts`) is made for 7 days, emailed unless unticked and shown to copy. The link opens once, as it shows the customer's details: the customer keeps the cart in that browser, and staff can send a new link from the draft. The customer pays at checkout through the normal path with every check; their order is linked to the draft's account when they pay with its email. Any change to the draft stops the link (the same database trigger as other cart links). A card payment the customer started and abandoned doesn't stop a new link: sending one cancels it (here and at Stripe); a payment still processing or one that went through does. A draft whose link was opened can't be deleted (the customer has the cart); it goes when the cart expires. Collection, a chosen day and gift choices are picked again by the customer at checkout.
- **Mark as paid** (`orders:mark_paid`: owner, staff): for money taken outside the shop (cash, card terminal, bank transfer, other) with a reference (no personal details; it goes on the status log, and the audit log only records that one was given). The form posts the total shown on the button, and it is refused if the order would now cost anything else ("The total is now ..."). A card payment the customer opened from a link is cancelled, here and at Stripe; if it still goes through, the order is flagged as a duplicate payment for a refund. The order is made by `insertOrderFromSnapshot` with an `offline` payment, as a bank-transfer order is: stock committed, the status log written by `moveOrder` with the method and reference, fulfilment started, and the normal confirmation email unless "Don't email the customer" is ticked. A draft with anything a module needs the customer's own answers for (a date of birth for an age-restricted item, health questions for a medicine) or with a subscription can't be marked paid: send a payment link instead.

Every step is a `MutationSpec` (`draft_order.*` in the audit log). The owner MCP server has no draft or customer-creation tools yet.

## Scheduled jobs

Some work can't wait for someone to open a page: retrying what failed halfway, and trimming tables that
grow without limit. Seven jobs do it, in `src/lib/jobs`. Each calls the functions the rest of the app already
uses (it adds no rule of its own) and is safe to run twice or at the same time as itself.

| Job | What it does | Reuses |
| --- | --- | --- |
| `webhooks` | Runs Stripe events again that were received but never finished: `failed`, `received`, or `processing` with a claim older than 5 minutes. 10 minutes to 14 days old, fewer than 10 attempts, oldest first. | `processWebhookOnce`, `handleStripeEvent` |
| `payments` | Payments with no order (`requires_payment`, `processing`, `failed`) made 15 minutes to 14 days ago are looked up in Stripe. A succeeded one gets its order (and confirmation email); a cancelled one is marked cancelled; the rest are left. Newest first. Needs Stripe. | `fulfilPayment`, `gateway.retrieveIntent` |
| `orders` | Held orders whose change window is over move to `processing`. | `releaseDueOrders` (`moveOrder`) |
| `subscriptions` | Subscriptions `pending` for 10 minutes are started again, and `subscription_not_started` is raised for any that still are. Open `subscription_cancel_needed` exceptions retry the Stripe cancel. Open `subscription_still_running` exceptions cancel again in Stripe and resolve on success. An exception is left alone for 5 minutes after its last change and after 10 failed tries is left for staff. | `startOrderSubscriptions`, `flagStalledSubscriptions`, `cancelStoppedSubscriptions`, `recancelInStripe` |
| `notifications` | Back-in-stock emails: sign-ups for a variant whose stock came back (marked by the inventory core) are emailed once, while the variant can be bought. A sign-up whose variant sold out again waits for the next restock. | `sendBackInStockEmails` |
| `cleanup` | Deletes expired rate-limit rows (ours and Better Auth's), customer sessions and sign-in tokens, admin sign-in links (a day after expiry) and sessions (a week after), carts past their expiry (30 days untouched), Stripe events processed more than 90 days ago, newsletter sign-ups whose link expired more than 30 days ago, and uploaded photos (`media_assets`) that no product, variant or option value uses, a week after upload, from storage first and then the table. Removes the saved priced cart (email, address) from payments that never became an order 60 days after they started. Retention periods: `RETENTION` in `cleanup.ts`. | `purgeExpiredRateLimits`, `purgeExpiredPending`, `purgeUnusedMedia` |
| `indexnow` | Off unless `discoverability.indexNow` is on in `src/shop.config.ts` and the shop has a public address. Tells IndexNow about product pages published, changed or taken down since the last run; a refused call is sent again next run ([discoverability](discoverability.md)). | `notifyIndexNow` |

Never touched by a job: orders and their lines, payments (apart from the abandoned cart copy), refunds, the audit
log, the status log, stock movements and the newsletter consent log.

The 14-day and 10-minute windows are measured from the run's `now`; the code a job calls (starting a
subscription, making an order) stamps rows with the real clock.

### Running them

- **Over HTTP**: `GET` or `POST /api/internal/cron/<job>` (`webhooks`, `payments`, `orders`, `subscriptions`,
  `notifications`, `cleanup`, or `all`, which runs them in that order sharing the time). The answer is JSON: `{ ok, results: [{ job,
  status, counts, errors, more, notes, durationMs }] }`; `status` is `ok`, `failed` (HTTP 500: an item
  failed, see the server log) or `skipped` (another run of that job holds the lock). Never cached.
- **From the command line**: `pnpm jobs list` and `pnpm jobs run <job|all> [--batch rows] [--budget seconds]`.
  The same functions, on the database and Stripe key in `.env.local` or `.env`. Exit code 1 if a job
  failed. This is how to run them locally and on a host without Vercel Cron: a system cron line such as
  `*/10 * * * * cd /srv/shop && pnpm jobs run all` (or `curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET"
  https://myshop.example/api/internal/cron/all`).

### Who may call the routes

`CRON_SECRET` (REQUIRED in production, at least 16 characters). A call must carry
`Authorization: Bearer <CRON_SECRET>`, which Vercel Cron sends by itself once the variable exists in the
project. The token is compared in constant time (`src/lib/jobs/auth.ts`). With no `CRON_SECRET`, production
refuses every call (503) and development answers only requests addressed to `localhost`. A wrong or missing
token is a 401, given before the job name is looked at. `src/proxy.ts` skips `/api`, and the route reads the
request, so it is rendered per call and never cached.

### Safe to repeat, bounded

- **One run at a time per job**: a transaction-level advisory lock (`pg_try_advisory_xact_lock`, `lock.ts`) is
  held by an open transaction while the job runs. A second run of the same job returns `skipped` instead of
  waiting; it goes with the transaction, so a crashed run leaves nothing behind. It is only ever *tried*, never
  waited for, and taken before any row lock, so it is outside the lock order above and can't take part in a
  deadlock. Other jobs are not blocked.
- **Row-level**: every job reuses a function that locks what it changes in the order above (the order, then
  variants, then lines; `fulfilPayment` locks the payment row; `releaseDueOrders` re-checks each order under
  `FOR UPDATE`; Stripe calls carry their idempotency keys), so a job running beside a webhook, the return page or
  a staff action is as safe as those are with each other. `cleanup` deletes with `FOR UPDATE SKIP LOCKED`.
- **Bounded**: `batchSize` rows (100) per step and a time budget (45 seconds over HTTP, shared by the jobs of an
  `all`; 5 minutes from the command line, 10 for `all`). When a job stops on either, its result says `more: true` and the next
  run carries on. A job checks the budget between items, so one Stripe call can finish after it.

### Adding a job

Write `src/lib/jobs/<name>.ts` exporting a `JobDefinition` (`run(ctx)` returns counts, `errors`, `more`), add the
name to `JOB_NAMES` (`types.ts`) and the definition to `JOBS` (`run.ts`), add a cron entry to `vercel.json`, and test it
the way `test/jobs/jobs.test.ts` does: move the rows to a made-up past and pass `now` just after it, so the job
sees only the test's own rows (tests never truncate).
