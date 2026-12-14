// Where the Tax page's statements come from (docs/tax.md): the tax office's own guidance, linked beside each
// question so an owner can read the rule itself. Official pages only (a tax office or the European
// Commission), never a blog or an adviser's site. A country with no entry here gets the EU-wide or UK page
// alone; add its tax office's pages to `HOME` when a shop is based there.

export type TaxReference = {
  /** Who says it: shown before the title ("Revenue"). */
  source: string;
  title: string;
  href: string;
};

const COMMISSION = "European Commission";

/** By the country the business is based in: its own tax office on registering, and on selling to the EU. */
const HOME: Record<string, { registering: TaxReference[]; eu: TaxReference[] }> = {
  IE: {
    registering: [
      {
        source: "Revenue",
        title: "Who should register for VAT, and the sales limits",
        href: "https://www.revenue.ie/en/vat/vat-registration/who-should-register-for-vat/persons-required-register-goods-services-abroad.aspx",
      },
    ],
    eu: [
      {
        source: "Revenue",
        title: "VAT on goods sent to customers in other EU countries",
        href: "https://www.revenue.ie/en/tax-professionals/tdm/value-added-tax/Part04-place-of-taxable-transactions-place-of-supply/distance-sales/vat-and-intra-community-distance-sales-of-goods.pdf",
      },
      {
        source: "Revenue",
        title: "The One Stop Shop (Union scheme)",
        href: "https://www.revenue.ie/en/tax-professionals/tdm/value-added-tax/part10-special-schemes/vat-ecommerce-rules/union-scheme-one-stop-shop-oss-20230531075846.pdf",
      },
    ],
  },
};

const EU_WIDE: TaxReference[] = [
  {
    source: COMMISSION,
    title: "The One Stop Shop",
    href: "https://vat-one-stop-shop.ec.europa.eu/one-stop-shop_en",
  },
  {
    source: "Your Europe",
    title: "VAT when you sell to other EU countries",
    href: "https://europa.eu/youreurope/business/taxation/vat/cross-border-vat/index_en.htm",
  },
];

const UK: TaxReference[] = [
  {
    source: "HMRC",
    title: "VAT and overseas goods sold directly to customers in the UK",
    href: "https://www.gov.uk/guidance/vat-and-overseas-goods-sold-directly-to-customers-in-the-uk",
  },
];

const RATES: TaxReference[] = [
  {
    source: COMMISSION,
    title: "Taxes in Europe Database (every EU country's VAT rates)",
    href: "https://ec.europa.eu/taxation_customs/tedb/index.html",
  },
  {
    source: COMMISSION,
    title: "VAT rates",
    href: "https://taxation-customs.ec.europa.eu/taxation/vat/vat-directive/vat-rates_en",
  },
];

/** The official guidance behind each part of the Tax page, for a business based in `home`. */
export function taxReferences(home: string): {
  /** "Is the business registered for VAT?" */
  registering: TaxReference[];
  /** "Have you joined the EU One Stop Shop?" */
  oneStopShop: TaxReference[];
  /** "Do you have a UK VAT number?" */
  uk: TaxReference[];
  /** The built-in rates. */
  rates: TaxReference[];
} {
  const own = HOME[home.toUpperCase()];
  return {
    registering: own?.registering ?? [],
    oneStopShop: [...(own?.eu ?? []), ...EU_WIDE],
    uk: UK,
    rates: RATES,
  };
}
