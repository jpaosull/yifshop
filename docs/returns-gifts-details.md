# Returns rules, gift options and product details

Three things a shop can add to its products and checkout. All of them are off or neutral until the owner
sets them up: a product can be returned as usual, nothing is offered as a gift, and a product page shows
only its description until it is given details.

## Items that can't be returned

Each product has a return rule (admin: the product's page, **Returns and gift wrap**; `returnRule` in
`pnpm product add`):

| Rule | What customers read |
| --- | --- |
| `standard` (default) | Nothing: the shop's returns policy applies. |
| `perishable` | This item can't be returned: it's perishable |
| `personalised` | This item can't be returned: made to your design |
| `hygiene` | This item can't be returned once opened: it's sealed for hygiene |
| `custom` | This item can't be returned: *your own reason* (`returnNote`, up to 200 characters) |

When a product has fields the customer fills in, the admin suggests "personalised".

Where it shows: on the product page next to delivery and returns, on the cart line, in the order summary at
checkout before payment, on the order pages and in the order confirmation email. The rule is copied onto the
order line when the order is made, so changing the product later never changes what a past customer was
told.

Returns: a customer asking for a return doesn't see those lines (they are listed with the reason instead),
and the server refuses them even if a browser sends one. Staff can still accept one in the admin (Returns >
New return): they must write a staff note saying why, and the audit row records that a non-returnable item
was accepted.

The returns policy page (`/legal/returns`) gets a short "Items marked as not returnable" section as soon as
any live product uses a rule other than standard.

Background (not legal advice): under EU and UK consumer law the 14-day right to cancel a distance sale
usually doesn't cover goods made to the customer's specifications or clearly personalised, goods that go off
quickly, and sealed goods that aren't suitable for return for health or hygiene reasons once unsealed. These
rules are for those cases. Faulty goods are a different matter: customers keep their rights for those
whatever the rule. Check with an adviser which of your products the exemptions really cover.

Code: `src/lib/returns/rules.ts` (rules and wording), `src/lib/returns/core.ts` (the refusal and the staff
note), `src/components/legal/NonReturnableNote.tsx`.

## Gift options

Per market, in the admin under **Gift options** (`/admin/gifts`, `shipping:write`):

- **Offer "This is a gift" at checkout.** The customer can add a message (up to 300 characters, line breaks
  kept, checked like personalisation by `src/lib/cart/abuse.ts`) and ask for a gift receipt (ticked by
  default): the packing slip then says "Gift receipt" and shows the message. A packing slip never shows
  prices.
- **Gift wrap price** (minor units; empty: no gift wrap; 0: free). It is added to the order like delivery,
  taxed at the market's standard rate through the same tax code (its own tax line on the order), and shows
  as "Gift wrap" in the totals, the order pages, the email and the admin. A product can be left out of gift
  wrap (large items): untick **Can be gift wrapped** on its page, or `"giftWrap": false` in
  `pnpm product add`. A cart with such a product isn't offered wrap. Gift wrap is not refunded by a return
  (like delivery); refund it by hand if you want to.

**Not with age-restricted items or medicines.** Gift options are not offered, and are refused by the server,
when the cart holds anything age-restricted (alcohol, tobacco, nicotine) or a medicine. Those are sold to the
buyer whose age or health answers were checked, and an age-restricted delivery may need ID at the door; a
gift hands them to someone nobody checked.

Where the choices are stored: `orders.gift`, `gift_message`, `gift_wrap`, `gift_wrap_minor`,
`gift_receipt`. They show on the customer's order pages, the confirmation email (message escaped), the admin
order page (Gift card), the packing slip, and the MCP `get_order` tool (the message inside
`customer_provided`).

Code: `src/lib/gifts/` (rules and settings), `src/components/checkout/GiftFields.tsx`.

## Product details

A product page shows a **Details** section (an accordion) built from what the owner fills in on the
product's page in the admin, or with `pnpm product add`:

- **Details (attributes):** an ordered list of label, value and optional unit (Metal: Sterling silver;
  Weight: 3 g). A variant can have its own values (admin: open the variant, **Details for this variant**;
  `attributes` on a variant in the file): each replaces the product's detail with the same label, or adds
  one. The table follows the variant the customer picks. Search engines get them as `additionalProperty`
  in the product's structured data.
- **Detail templates** (admin: Products > **Detail templates**): a category can list the details its products
  usually need (jewellery: metal, stone, carat, weight | g). They show as empty rows ready to fill in on each
  product of that category; rows left empty aren't saved.
- **Questions and answers:** written by the shop, shown on the product page. They are not sent as FAQ
  structured data: Google shows FAQ results only for well-known government and health sites since 2023.
- **Food information** (only when ticked as food or drink): ingredients, the 14 allergens of EU regulation
  1169/2011 (and the UK's retained version) as "contains" and "may contain", storage, shelf life and optional
  nutrition per 100 g or 100 ml. Food sold online must show this before purchase: the allergens are shown
  in a box above the add-to-cart button, in the Ingredients and allergens panel, and on the cart line. Get
  the information from the producer and check it; the shop only shows what is entered.
- **Downloads:** PDFs such as a certificate, care guide or manual, up to 10 per product and 10 MB each.
  Uploaded in the admin (the same storage as photos: Cloudflare R2, or `public/uploads/` in development) or
  given as a path under `public/` or an `https://` address. The server checks an upload is really a PDF by
  its bytes, whatever its name, and stores it to be downloaded rather than opened in the page. Like photos,
  an upload no product lists any more is deleted by the daily cleanup after a week.

Product file keys (`pnpm product add`, MCP `upsert_product`): `returnRule`, `returnNote`, `giftWrap`,
`attributes`, `faqs`, `food` (`null`: not food), `downloads`, and `attributes` on a variant. Left out, each
keeps its current value. The `add-product` skill has the format.

Code: `src/lib/catalog/knowledge.ts` (schemas and helpers), `src/lib/catalog/knowledge-admin.ts` (admin
changes), `src/components/catalog/ProductDetails.tsx`, `src/lib/media/document.ts` (PDF uploads).
