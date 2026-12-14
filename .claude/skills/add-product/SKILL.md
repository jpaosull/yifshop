---
name: add-product
description: Add or change a product in this Yifshop shop: options (size, colour), personalised fields, pre-order, coming soon, a sale, subscribe & save, photos, stock, age-restricted (alcohol, tobacco, vapes), non-prescription medicines. Use when the user says "add a product", "change this product's price", "put X on sale", "make X a pre-order", or wants products loaded into a running shop.
---

# Add or change a product

There are two routes. Pick by asking: is the shop live, or does its database already hold products someone changed in the admin?

- **Before launch** (the database is only what the seed made): edit `src/db/seed.ts`, then `pnpm db:seed`.
- **A running shop**: write a product file and run `pnpm product add --file <file>`. Or tell the user to do it in `/admin/catalogue`.

Never re-run the seed against a live shop's database: it puts every seeded product back to what the file says.

Read `CLAUDE.md` ("Product model") first if you haven't.

## Route 1: before launch, in the seed

Add an entry to `PRODUCTS` in `src/db/seed.ts`. The `SeedProduct` and `SeedVariant` types there document each key; the sample products show each case. Then:

```bash
pnpm db:seed
```

The seed matches on product slug and SKU, so running it again updates in place. It does not change a variant's stock or a market's on/off switch after the first run, and it never changes an existing delivery rate.

If you remove a sample product, update the tests that name it (see the `new-shop` skill, step 3).

## Route 2: a running shop, with `pnpm product add`

Write the product as JSON (keep it out of the repository, or in a folder the user chooses), check it, then save it:

```bash
pnpm product add --file product.json --dry-run
```

```bash
pnpm product add --file product.json
```

`--dry-run` runs every check against the database and saves nothing. The command uses `DATABASE_URL` from `.env.local` or `.env`, else the local database. Confirm with the user which database that is before saving to a hosted one.

It matches the product on `slug` and each variant on `sku`: a new slug adds a product, an existing one updates it. Every change goes through the admin's own catalogue functions (`src/lib/catalog/import.ts` calls them), so the same validation, stock ledger, price history and audit log apply. Audit rows show the actor `cli` / `product-import`. It saves the whole product or nothing.

A full example is in `example-product.json` next to this file.

### The file

| Key | Type | Notes |
| --- | --- | --- |
| `slug` | string, required | Lower-case letters, digits, dashes. The product's URL: `/ie/p/<slug>`. |
| `title` | string, required | |
| `summary` | string | One line under the title. Up to 200 characters. |
| `description` | string | Plain text; a blank line starts a new paragraph. |
| `category` | string | The shop's own grouping. Default `general`. |
| `taxClass` | string | What kind of thing it is for tax: `standard` (most things, the default), `books` (printed books), `food` (everyday groceries, not sweets or drinks), `childrens_clothing`, `zero` (only if the owner's accountant says no VAT applies). The shop picks each country's rate from it (`docs/tax.md`). Ask the owner if unsure; never guess a lower rate. |
| `status` | `"live"` or `"draft"` | A new product defaults to `live`. Draft hides it. |
| `availability` | `"available"`, `"preorder"`, `"coming_soon"` | |
| `expected` | string or null | Read after "Expected": `"March 2027"`. For pre-order and coming soon. |
| `photos` | `[{ "src", "alt" }]` | `src` is a path under `public/` (`/products/mug.jpg`) or an `https://` link. First is the main photo. |
| `fields` | array | What the customer fills in per item. See below. |
| `searchText` | string | Extra words for search. |
| `sortOrder` | integer | Order on the home page, lowest first. |
| `subscribe` | object or null | `{ "percentOff": 10, "intervals": [{ "unit": "month", "count": 1 }] }`. `null` switches it off. |
| `restricted` | `"alcohol"`, `"tobacco"`, `"nicotine"` or null | Age-restricted (vapes and pouches are `nicotine`). Sold only where `restricted` in `src/shop.config.ts` switches it on. See below. |
| `minimumAge` | integer or null | The product's own minimum age. Can raise the market's age, never lower it. |
| `medicine` | object or null | A non-prescription medicine. Sold only where `medicines` in `src/shop.config.ts` switches its category on. See below. `null` makes it an ordinary product. |
| `options` | array | What the customer chooses between: Size, Colour (at most 3). See below. Leave out for a product with one variant. |
| `variants` | array | What is bought: one per combination of options. See below. |
| `defaultSku` | string or null | The variant shown first. Left out: the first one in stock. |

Each option:

| Key | Type | Notes |
| --- | --- | --- |
| `name` | string, required | `"Size"`, `"Colour"`. Unique within the product, ignoring case. |
| `kind` | `"buttons"`, `"swatch"`, `"dropdown"` | How it is picked. Default: `swatch` for Colour/Color, else `buttons`. |
| `values` | array, required | In the order shown. Each is a label (`"M"`) or `{ "label", "swatch", "image" }`. |

A value's `swatch` is a colour (`"#1f2a44"`), a small picture (`"/products/swatch-linen.png"`), or `{ "color", "image" }`. Its `image` is one of the product's `photos` (its `src`): the page switches to that photo when the value is picked, so give a photo per colour. At most 100 values per option and 250 variants per product (`variantLimits` in `src/shop.config.ts`).

Each variant:

| Key | Type | Notes |
| --- | --- | --- |
| `sku` | string, required | Letters, digits, `.` `_` `-`. Saved in upper case. |
| `options` | object | Its value of every option, by name: `{ "Size": "M", "Colour": "Navy" }`. Required when the product has `options`; no two variants may have the same values. |
| `title` | string | Only for the older single-title format (no `options`): `"Navy"`. Its name is otherwise built from the values: "Size: M · Colour: Navy". |
| `barcode` | string or null | GTIN (EAN-8, UPC-A, EAN-13, GTIN-14) with a valid check digit, for feeds and search engines. One per variant. |
| `image` | string or null | One of the product's photos (its `src`) for this variant, when its values' photos aren't enough. |
| `prices` | object, required | Minor units per market key: `{ "IE": 1600, "GB": 1400, "EU": 1600, "US": 1800 }`. 1600 is 16.00. A market left out: not sold there. Only the shop's markets are accepted. |
| `sale` | object | Per market key: a sale price (`1200`), or `{ "price": 1200, "starts": "2027-01-01T09:00", "ends": "2027-01-31T23:59" }` in the shop's time zone. Must be below the price. |
| `costMinor` | integer or null | What one costs the shop, for margins. |
| `costCurrency` | `"EUR"`, `"GBP"`, `"USD"` | Defaults to the default market's currency. |
| `stock` | integer or null | Units available to sell, at the default location. `null`: not counted (made to order, digital). |
| `weightGrams` | integer or null | Packed weight, for shipping labels. |
| `active` | boolean | `false` hides the variant. |
| `volumeMl` | integer or null | Alcohol: one unit's volume in ml, for minimum unit pricing. |
| `abv` | number or null | Alcohol: strength in % (`40`, `12.5`). |
| `heldBack` | integer | Units kept back from sale at the default location (they stay on hand). Needs `inventory:manage`, like `stock`. |
| `sellLimit` | integer or null | A limited run: sell at most this many, counted from when it is first set. `null` clears it. |
| `sellLimitName` | string or null | The run's name, for staff ("First batch"). |
| `resetSellLimit` | boolean | `true`: start counting the limited run again from now (a new batch). |
| `maxPerOrder` | integer or null | At most this many of the variant in one order. |
| `maxPerCustomer`, `maxPerCustomerDays` | integers or null | At most this many per buyer every so many days (both or neither). |
| `backorder` | boolean | Keep selling when out of stock; the extra units are a backorder. |
| `backorderExpected` | string or null | When more is expected ("early March"), shown with the backorder. |
| `lowStockAt` | integer or null | Show "Only N left" from this many (0 never; `null` the shop's `lowStockShown`). |

The product itself also takes `maxPerOrder`, `maxPerCustomer` and `maxPerCustomerDays`, over all its variants together. Left out, each of these keeps its current value.

For shops that let customers choose a delivery or collection day (`docs/delivery-dates.md`), the product also takes `noticeDays` (integer 0 to 365 or null: the days' notice it needs, e.g. `3` for "cakes need 3 days' notice"; the longest in a cart wins) and `dailyLimit` (integer or null: the most units of it, all variants and markets together, due on one day, e.g. `20`). Left out, each keeps its current value; `null` clears it.

Returns, gift wrap and details (`docs/returns-gifts-details.md`), each optional; left out, each keeps its current value:

| Key | Type | Meaning |
| --- | --- | --- |
| `returnRule` | `"standard"`, `"perishable"`, `"personalised"`, `"hygiene"` or `"custom"` | Whether it can be returned. Anything but standard is shown before payment ("This item can't be returned: made to your design") and kept out of customer return requests. Suggest `"personalised"` for a product with `fields` made to each customer's design. |
| `returnNote` | string or null | The reason for `"custom"` (up to 200 characters), read after "This item can't be returned:". |
| `giftWrap` | boolean | `false` for items that can't be gift wrapped (large or awkward). Default `true`. |
| `attributes` | `[{ "label", "value", "unit"? }]` | Details shown in a table and to search engines, in order: `[{ "label": "Metal", "value": "Sterling silver" }, { "label": "Weight", "value": "3", "unit": "g" }]`. Labels unique, up to 40. A variant can have its own `attributes` too: each replaces the product's with the same label. |
| `faqs` | `[{ "question", "answer" }]` | Questions and answers shown on the product page, up to 30. |
| `food` | object or null | Food or drink only: `{ "ingredients": "...", "contains": ["milk", "eggs"], "mayContain": ["tree_nuts"], "storage": "...", "shelfLife": "...", "nutrition": { "per": "100g", "energyKj": 1800, "energyKcal": 430, "fat": 21, "saturates": 13, "carbohydrate": 55, "sugars": 30, "protein": 6, "salt": 0.4 } }`. Allergen keys: `cereals_gluten`, `crustaceans`, `eggs`, `fish`, `peanuts`, `soya`, `milk`, `tree_nuts`, `celery`, `mustard`, `sesame`, `sulphites`, `lupin`, `molluscs`. `nutrition` is optional (all figures or none). `null`: not food. Ask the owner for the producer's information; never guess allergens. |
| `downloads` | `[{ "src", "name" }]` | PDFs listed on the product page: a path under `public/` or an `https://` address ending `.pdf`, up to 10. On a live shop, upload them in the admin (Downloads card) instead. |

What a left-out key does on an existing product:

- Product keys left out keep their current value. On a new product they take the defaults.
- A variant's `prices` and `sale` together replace that variant's whole price list. Leave a market out and it stops being sold there. Leave `sale` out and any sale on that variant ends.
- A variant's `stock` left out keeps the current figure. A new figure is recorded in the stock ledger as a count at the default location.
- Variants not in the file are left as they are. The command lists them. Turn one off with `"active": false`; never delete a variant that has been ordered.
- `subscribe` left out keeps the current setting.
- `restricted` and `minimumAge` left out keep the current setting; a variant's `volumeMl` and `abv` too.
- `medicine` left out keeps the current setting; given, it replaces the product's whole medicine details.
- `options` left out keeps the product's options. Given, options and values missing from the product are added, kinds, swatches and value photos are set, and both follow the file's order. Values not in the file are kept, after the listed ones. An option the product has that the file leaves out is refused (delete it in the admin), except `Option`, which the file's options replace.

## Cases people ask about

**Photos.** Square, since cards and the gallery crop to a square. Give every photo a real `alt`. Up to 20 per product.
- **On a live shop**: the owner uploads them in the admin (product page, Photos card: drop files or "Add photos", drag to reorder, first is the main photo, alt text required). Uploads go to Cloudflare R2 (`docs/deploy.md`, "Photo storage"); the server checks the type (JPEG, PNG, WebP, AVIF), removes location and camera details, shrinks to 2000 px and saves WebP. Without R2 the admin can only add photos by URL. Locally, uploads go to `public/uploads/` (gitignored).
- **Before launch** (seed or `pnpm product add`): JPG or WebP, about 1600 x 1600 pixels, under about 500 KB each, in `public/products/` with lower-case names and no spaces. On a hosted shop, a new file in `public/` needs a deploy before it shows, so use the admin uploader there instead.
- Photos on another host (an `https://` link) need that host in `CSP_IMG_ORIGINS` (see `.env.example`); the R2 address is allowed automatically.

**A product with options** (size, colour). List them in `options`, and give each variant its `options` by name: one variant per combination you sell, each with its own `sku`, prices and stock. You needn't make every combination: the product page greys out the ones that don't exist and marks the ones sold out (a customer can ask to be emailed when a sold-out one is back). Give each colour a swatch and, ideally, its own photo (`image`). See `cotton-tee` in `src/db/seed.ts`.

In the admin, staff can also generate every combination (or a chosen few) from one variant's price, cost and weight, edit a group at once ("all Large"), and rename or reorder options and values; the variants' names follow.

The older format, one `title` per variant and no `options`, still works: the titles become the values of one option called `Option`, shown on its own ("Large"). Existing products were moved onto options this way. To turn such a product into Size x Colour, write the file with `options`, and the `Option` option is replaced.

**A personalised product.** Add `fields`. Each has `key` (lower-case, starts with a letter), `label`, `type` (`text`, `textarea`, `date` or `select`), `required`, and optionally `maxLength`, `options` (required for `select`) and `help`. Answers are checked against these at add-to-cart and stored with the order. See `engraved-keyring` in `src/db/seed.ts`.

**Pre-order.** `"availability": "preorder"` and `"expected": "March 2027"`. Customers pay now. A `stock` figure caps how many can be pre-ordered; leave it out for no limit. Ask the user what date they are willing to promise. `README.md` ("Pre-order and coming soon") explains how these orders run.

**Coming soon.** `"availability": "coming_soon"`, an optional `expected`, and `"variants": []` is fine. The page shows a sign-up instead of a buy button. When it goes on sale, change `availability`, give it a priced variant, then press "Email the people waiting" on the product in the admin.

**Putting it on sale.** One variant in one market: its `sale` key. A percentage off a whole product in one market: "Put on sale" on the product's page in the admin (no file needed). In IE and EU the struck-through price is the lowest of the previous 30 days, worked out for you. `README.md` ("Sales") has the rules. Shop-wide discount codes are in `/admin/discounts`, not on the product.

**Subscribe & save.** `"subscribe": { "percentOff": 10, "intervals": [...] }`. The intervals offered are a fixed list (`INTERVAL_CHOICES` in `src/lib/subscriptions/settings.ts`): every 1, 2, 3, 4, 6 or 8 weeks, or 1, 2, 3 or 6 months. Live renewals need Stripe Billing set up (`docs/operations.md`, "Subscriptions").

**Alcohol, tobacco, vapes** (the age-restricted module, `src/modules/age-restricted`; without it these keys are refused). Set `restricted` (and for alcohol each variant's `volumeMl` and `abv`). The product shows as "Not available in this country" until the owner switches the category on for a market in `restricted.markets` in `src/shop.config.ts`, which is a legal decision for them, not you: point them to `docs/restricted-products.md` and don't switch it on unasked. Where a market has minimum unit pricing (Ireland: 10c per gram of alcohol), a price below it is refused. Restricted products can't have `subscribe`. Never add them to the seed's sample products (the demo stays neutral). Example file:

```json
{
  "slug": "harbour-gin",
  "title": "Harbour Gin",
  "summary": "Small-batch gin, 70 cl",
  "category": "general",
  "restricted": "alcohol",
  "photos": [{ "src": "/products/harbour-gin.jpg", "alt": "A bottle of Harbour Gin" }],
  "variants": [
    { "sku": "GIN-70CL", "title": "70 cl", "volumeMl": 700, "abv": 40, "prices": { "IE": 3800, "GB": 3400 }, "stock": 24 }
  ]
}
```

In Ireland 700 ml at 40% must cost at least EUR 22.10. Alcohol is taxed at the standard rate: leave `taxClass` out.

**Medicines (non-prescription)** (the pharmacy module, `src/modules/pharmacy`; without it the key is refused). Set `medicine`: `category` is `"general_sale"` or `"pharmacy_only"`; prescription-only is refused and can't be sold. `ingredients` lists each active ingredient by name with its strength per unit (a tablet, a ml) and unit (`mg`, `mcg`, `g`, `ml`, `iu`, `percent`); new names join the shop's ingredient list. Optional: `unitsPerPack`, `doseForm`, `leafletUrl` (https), `warnings`, `questions` (asked at checkout; each answer leads to `allow`, `warn`, `block` or `review`) and `limits` (`days: null` per order, or a number of days per customer; `maxPacks`, or `maxMg` on an ingredient in the admin). Which medicines, questions and limits are a pharmacist's decision, not yours: ask the owner, and point them to `docs/medicines.md`. Don't switch the category on in `src/shop.config.ts` unasked. Medicines can't have `subscribe` or `restricted`. Never add them to the seed's sample products. Example file:

```json
{
  "slug": "ibuprofen-200",
  "title": "Ibuprofen 200 mg tablets",
  "summary": "Pain relief, 24 tablets",
  "status": "live",
  "medicine": {
    "category": "pharmacy_only",
    "ingredients": [{ "name": "Ibuprofen", "strength": 200, "unit": "mg" }],
    "unitsPerPack": 24,
    "doseForm": "tablets",
    "leafletUrl": "https://example.com/leaflets/ibuprofen-200.pdf",
    "warnings": "Do not take with other medicines containing ibuprofen or other NSAIDs.",
    "questions": [
      {
        "key": "stomach",
        "text": "Have you ever had a stomach ulcer?",
        "type": "yes_no",
        "yes": { "action": "block", "message": "Ibuprofen isn't suitable if you've had a stomach ulcer. Please talk to a pharmacist." },
        "no": { "action": "allow" }
      },
      {
        "key": "other",
        "text": "Do you take any other medicines?",
        "type": "select",
        "options": [
          { "label": "No", "outcome": { "action": "allow" } },
          { "label": "Yes", "outcome": { "action": "review" } }
        ]
      }
    ],
    "limits": [{ "days": null, "maxPacks": 1, "maxMg": null }, { "days": 30, "maxPacks": 2, "maxMg": null }]
  },
  "variants": [{ "sku": "IBU-200-24", "prices": { "IE": 450 }, "stock": 40 }]
}
```

A `number` question has `min`, `max` and `ranges`: `[{ "min": 65, "outcome": { "action": "review" } }]`. Clash rules between ingredients are set in the admin (Pharmacy > Ingredients and clash rules), not in the file.

**Changing a price only.** Write the file with the product's `slug`, `title` and the variants with their new `prices`. Include any `sale` you want to keep.

## Check it

- `pnpm product add` prints what it added and any warnings (a missing photo file, a market with no price, a live product nobody can buy).
- Open `http://localhost:3000/<market>/p/<slug>` in each market it is sold in, and add it to the cart.
- In `/admin/catalogue`, open the product; the audit log at `/admin/audit` shows each change.
