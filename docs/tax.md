# Tax

Most people who run a small shop don't know what a "distance sale" or a "one-stop shop" is, and shouldn't have to. The shop works tax out from three things the owner does know, and says what it is doing in plain words:

1. **Where the business is based**: `seller.country` in `src/shop.config.ts`.
2. **Where it is registered for tax**: a few yes/no questions in the admin under Settings, Tax.
3. **What kind of thing each product is**: "Most things", "Printed books", "Everyday food and drink", "Children's clothes and shoes", chosen on the product.

Nobody types a tax rate. The rates ship with the template (`src/lib/tax/rates.ts`).

This is a working tax engine, not tax advice. Every rate and rule here is for your accountant to confirm before launch, and `pnpm launch:check` says so until they have.

## The Tax page in the admin

Settings, Tax (owner only) has four parts.

- **What you need to do.** A short list, most urgent first, each saying why it matters and what happens if you leave it. For example: "Say whether the business is registered for VAT in Ireland", "You're close to the EU's €10,000 limit", "Ask your accountant for the VAT rate on everyday food and drink in Italy". When there is nothing to do, it says so.
- **The questions.** "Is the business registered for VAT in Ireland?", "Have you joined the EU One Stop Shop?", "Do you have a UK VAT number?". Only the ones that apply to the countries the shop sells to are asked. A yes takes the tax number and, if the registration starts on a later day, that day: the shop switches over on it.
- **What your customers are charged.** For every country the shop delivers to: the rate, and a sentence saying why.
- **Rates from your accountant.** Only for when your accountant gives you a different rate for one kind of goods in one country. It wins over the built-in rate from the next order.

Each question links to the official guidance it rests on (the tax office's own pages and the European Commission's), so an owner can read the rule itself.

Every change is recorded in the audit log.

## What the shop does with the answers

| The sale | What is charged |
|---|---|
| In the home country | The home country's VAT. None at all if the business has said it isn't registered. |
| Sent to another EU country, under the EU's €10,000 a year limit | The home country's VAT, as for a sale at home. |
| Sent to another EU country, once the One Stop Shop is joined or the limit is passed | That country's VAT, at the rate for the kind of goods. |
| Sent to a country where the business has its own registration | That country's VAT. |
| Collected from a collection point in another country | That country's VAT (it is a sale there), and a to-do if there is no registration there. |
| Sent to the UK from outside it | UK VAT, on orders up to £135. UK checkout stays closed until the owner says the business is registered. |
| Sent to the United States | No sales tax yet. `src/lib/tax/us-nexus.ts` watches each state's limit and the Tax page says when one is near. |
| Sent anywhere the business has no registration | Nothing at checkout; the customer may be asked for import tax on delivery. |

Until the home question is answered, the shop charges the home country's VAT as if the business were registered, and the launch check fails.

Prices in the shop include VAT (except in the US market), so a different rate changes how much of the price is VAT, never what the customer pays.

Each order keeps why it was taxed the way it was (`orders.tax_scheme`), the tax number it was sold under, and a tax line per order line with the country, rate and kind of goods. The admin's order page shows it as a sentence under "Why this tax".

## Kinds of goods

A product's kind (`products.tax_class`, "What kind of thing is it, for tax?" on the product page, `taxClass` in a product file) picks the rate in each country. The built-in table has, checked against the European Commission's Taxes in Europe Database on 14 December 2026:

- the standard rate for the 27 EU countries and the UK;
- printed books in every country that has a lower rate for them;
- everyday food and drink where one rate covers it. Nine countries split food across several rates (Austria, Croatia, Cyprus, Hungary, Italy, Latvia, Portugal, Slovakia, Spain): the shop charges the standard rate there and the Tax page asks you to get the rate from your accountant;
- children's clothes and shoes in Ireland, the UK and Luxembourg, the only three with a rate for them.

Where the shop has no rate on file for a kind of goods in a country, it uses that country's standard rate and tells you. That is the safe side: more VAT declared than owed, never less, and the customer pays the same.

A rate change with a start date goes in `RATE_CHANGES`, so it can ship ahead of the day and old sales stay as they were.

## Where the rules come from

The links shown on the Tax page are in `src/lib/tax/references.ts`: official pages only, by the country the business is based in. Add a country's tax office there when a shop is based in it.

- EU sales and the €10,000 limit: Revenue, [VAT and intra-Community distance sales of goods](https://www.revenue.ie/en/tax-professionals/tdm/value-added-tax/Part04-place-of-taxable-transactions-place-of-supply/distance-sales/vat-and-intra-community-distance-sales-of-goods.pdf); European Commission, [The One Stop Shop](https://vat-one-stop-shop.ec.europa.eu/one-stop-shop_en).
- The One Stop Shop itself: Revenue, [Union scheme](https://www.revenue.ie/en/tax-professionals/tdm/value-added-tax/part10-special-schemes/vat-ecommerce-rules/union-scheme-one-stop-shop-oss-20230531075846.pdf).
- Registering for VAT in Ireland and its sales limits: Revenue, [VAT thresholds](https://www.revenue.ie/en/vat/vat-registration/who-should-register-for-vat/persons-required-register-goods-services-abroad.aspx).
- UK orders of £135 or less: HMRC, [VAT and overseas goods sold directly to customers in the UK](https://www.gov.uk/guidance/vat-and-overseas-goods-sold-directly-to-customers-in-the-uk).
- Rates: European Commission, [Taxes in Europe Database](https://ec.europa.eu/taxation_customs/tedb/index.html).

Two places the shop is stricter than the rule, on purpose: the EU limit is measured without VAT and the shop counts order totals with it, so it switches a little early; and goods with excise duty (alcohol, tobacco) can't go through the One Stop Shop, which the shop doesn't account for yet.

## For developers

- `src/lib/tax/position.ts` decides which tax applies (pure: `taxPosition(context, sale)`). `rates.ts` gives the rate. `index.ts` does the arithmetic behind the `TaxCalculator` interface; put another calculator in `getTaxCalculator` to use a tax service for a market.
- `explain.ts` turns a position into a sentence and the shop's situation into the to-do list. Keep its words free of tax jargon: there is a test for that.
- `context.ts` loads the owner's answers. While the admin holds no answer for a place it falls back to `seller.vatNumber` in the config (registered at home) and to `UK_VAT_REGISTERED` and `UK_VAT_NUMBER`.
- The owner's answers are shop-wide rows, and tests share one database: a test that saves one runs in a transaction it rolls back (`test/admin/tax.test.ts`).

## Not done yet

- A VAT and One Stop Shop report by country and rate, and refunds taking their tax back out of it.
- Business customers: a VAT number at checkout, reverse charge, tax-exempt customers.
- US sales tax once registered in a state.
- Duties, and UK orders over £135.
- Numbered VAT invoices.
- Real exchange rates (`src/lib/checkout/fx.ts` is still a fixed placeholder).
- Northern Ireland is treated as the rest of the UK. For goods it follows EU VAT rules: check with your accountant before selling there.
- The line under prices ("Prices include VAT") and the footer don't change when the business isn't VAT registered. Change `taxNote` in `src/lib/markets.ts` if that is you.
- Delivery is taxed at the standard rate of the country that applies, whatever is in the parcel.
- Markets are still the four in `src/lib/markets.ts`, and the EU market is "every EU country except Ireland". A business based elsewhere needs that list changed too.
