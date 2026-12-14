/**
 * Everything that makes this shop this shop. Change this file first when starting a new shop; colours and
 * fonts are in src/app/globals.css, products are in src/db/seed.ts (and then the admin).
 *
 * Pure data: safe to import from server and client code. No secrets here (those are in .env).
 */
import type { MarketCode } from "@/lib/markets";

// The modules' categories, written out here so this file stands alone when a module is removed (the modules
// check their own lists against these: src/modules/age-restricted/categories.ts, src/modules/pharmacy/).
type RestrictedCategory = "alcohol" | "tobacco" | "nicotine";
type MedicineCategory = "general_sale" | "pharmacy_only";

/** One category in one market: whether it is sold there, and an optional higher minimum age. */
export type RestrictedSale = {
  /** True only once the shop holds the licences to sell this category to this market. */
  sell: boolean;
  /** Raise the market's legal minimum (src/lib/markets.ts). Lower values are ignored. */
  minimumAge?: number;
};

export interface ShopConfig {
  /**
   * Short machine name: lower-case letters, digits and dashes. Used in cookie names, the default local
   * database name and the Stripe app name. Changing it after launch signs everyone out and empties carts.
   */
  id: string;
  /** The shop's name wherever customers read it. */
  name: string;
  /** The live address, no trailing slash. Used for links in emails, the sitemap and share cards. */
  url: string;
  /** One short line: page titles, the share card, the footer. */
  tagline: string;
  /** One or two sentences for search engines and link previews. */
  description: string;
  /** Order numbers read `<prefix>-100001`. Upper-case letters and digits. */
  orderPrefix: string;
  /** Where customers can reach a person. Shown in the footer and in emails. */
  supportEmail: string;
  /**
   * The markets this shop sells in, default first. Each is a section of the site (/ie, /uk, /eu, /us) with
   * its own currency, prices and tax rules (src/lib/markets.ts). A market also needs prices and a shipping
   * rate in the database, and its switch on in the admin, before anyone can buy there.
   */
  markets: readonly [MarketCode, ...MarketCode[]];
  /** Who the customer is buying from, for the footer, emails and invoices. */
  seller: {
    legalName: string;
    /** One line per array item. */
    address: readonly string[];
    /** VAT number in the seller's home country, if registered. */
    vatNumber: string | null;
  };
  /** IANA time zone for the shop's books and for times shown to staff. */
  timeZone: string;
  /** Minutes after payment in which the customer may fix their details or cancel. 0 switches it off. */
  holdMinutes: number;
  /** Days after delivery in which a customer may ask to return items themselves. 0: only staff open returns. */
  returnWindowDays: number;
  /**
   * The home page. "catalogue" lists every live product; a product slug makes that product the home page
   * (a one-page shop), with the others, if any, listed underneath.
   */
  home: "catalogue" | { product: string };
  /**
   * Optional words and pictures for the home page's sections (src/components/home). A section whose entry is
   * missing is not shown. Write only what is true about the shop: no invented reviews, awards or promises.
   */
  content?: {
    /** One word of the tagline to set apart (it must appear in `tagline`). */
    heroHighlight?: string;
    /** Up to four short, true points, shown in a band under the products. `icon` is a lucide icon name. */
    values?: {
      icon: "truck" | "rotate" | "pencil" | "heart" | "leaf" | "gift";
      title: string;
      body: string;
    }[];
    /** A picture (under public/) and a short paragraph about the shop. */
    story?: { heading: string; body: string; image: { src: string; alt: string } };
    /** Questions and answers. Delivery and returns answers must agree with the shop's real settings. */
    faq?: { question: string; answer: string }[];
  };
  /** Offline payment at checkout (bank transfer or cheque): the order waits until staff mark it paid. */
  offlinePayment: {
    enabled: boolean;
    /** What the option is called at checkout, e.g. "Bank transfer" or "Cheque". */
    label: string;
    /** How to pay, shown after the order is placed and in its email. One line per array item. */
    instructions: readonly string[];
  };
  /**
   * Express checkout buttons (Apple Pay, Google Pay, Link) through Stripe: one tap takes the wallet's email,
   * name, phone, delivery address and payment. `cart`: above "Go to checkout" on the cart page. `product`:
   * under "Add to cart" on product pages, buying just that item. Off by default. Shown only where Stripe is
   * set up, the wallet is available and the cart needs nothing else (docs/deploy.md, "Payment methods").
   */
  expressCheckout: { cart: boolean; product: boolean };
  /**
   * Which ways to pay Stripe offers at checkout (src/lib/payments/methods.ts).
   * - "cards" (the default): cards, plus Apple Pay, Google Pay and Link, which pay by card and confirm at
   *   once. No redirects, no bank debits: an order is always paid when it is made.
   * - "all": every method turned on in the Stripe Dashboard, including Klarna, iDEAL, Bancontact, EPS and
   *   SEPA Direct Debit. Some leave the shop for the bank's page and some take days to confirm (the order is
   *   made when they do; docs/deploy.md, "Payment methods").
   */
  paymentMethods: "cards" | "all";
  /**
   * The parcel used for carrier labels when a shipment's weight isn't known (some variant has no weight), and
   * its size. Staff can change the weight when buying a label.
   */
  parcel: { weightGrams: number; lengthCm: number; widthCm: number; heightCm: number };
  /**
   * The terms, privacy, returns and delivery pages (src/app/[market]/legal) are templates filled from this
   * file. Have them checked for the countries you sell in, then set `reviewed` to true to remove the
   * "Template" notice from each page.
   */
  legal: {
    reviewed: boolean;
    /** Company registration number, if the seller has one. */
    registrationNumber: string | null;
    /** The law and courts the terms refer to, as a phrase: "the laws of Ireland". */
    governingLaw: string;
    /** When the pages were last changed, as shown on them: "1 January 2027". */
    updated: string;
  };
  /** Links in the footer. `href` is a path inside the market section ("/about") or a full URL. */
  footerLinks: readonly { label: string; href: string }[];
  /**
   * Limits on product options (size, colour). A product has at most 3 options (a database rule); these cap the values of one option and the variants (combinations) of one product. Left out:
   * 100 values and 250 variants.
   */
  variantLimits?: { maxValuesPerOption: number; maxVariantsPerProduct: number };
  /**
   * Most products the home page grid (and the "more" grid under a product) reads and shows, in shop order.
   * A guard for very large catalogues, so a small shop never notices it. Left out: 500.
   */
  productGridLimit?: number;
  /**
   * Show "Only 3 left" on the product page when a counted variant has this many available to sell, or fewer
   * (a variant can set its own figure). null: never. Left out: 5.
   */
  lowStockShown?: number | null;
  /**
   * Age-restricted products: alcohol, tobacco, vapes and nicotine products (docs/restricted-products.md).
   * Off everywhere: a product marked with one of these categories can't be bought in a market until that
   * category is switched on for it here. Only switch one on once you hold the licences it needs there.
   */
  restricted: {
    /**
     * Per market, per category. Leave a market or category out to keep it off. For example
     * `{ ie: { alcohol: { sell: true } } }` sells alcohol in Ireland to buyers 18 and over.
     */
    markets: Partial<Record<MarketCode, Partial<Record<RestrictedCategory, RestrictedSale>>>>;
    /**
     * Ask "Are you over N?" on the first visit to a market that sells any restricted category (remembered
     * in a cookie). Checkout asks for a date of birth either way.
     */
    ageGate: boolean;
    /**
     * Wording shown on the product page of every product in the category, e.g. a health warning the law
     * requires where you sell. One paragraph per array item. Empty: only the age notice is shown.
     */
    warnings: Record<RestrictedCategory, readonly string[]>;
    /** Categories discount codes never apply to (some laws restrict promotions on them). */
    noDiscounts: readonly RestrictedCategory[];
  };
  /**
   * Non-prescription medicines (docs/medicines.md). Off everywhere: a product marked as a medicine can't be
   * bought in a market until its category is switched on for it here. Only switch one on once you are
   * registered with the medicines regulator there. Prescription-only medicines are never sold.
   */
  medicines?: {
    /**
     * Per market, per category. Leave a market or category out to keep it off. For example
     * `{ ie: { general_sale: { sell: true }, pharmacy_only: { sell: true } } }`.
     */
    markets: Partial<Record<MarketCode, Partial<Record<MedicineCategory, { sell: boolean }>>>>;
    /**
     * When a pharmacy medicine waits for a pharmacist: "always" (every order with one, the default) or
     * "when_flagged" (only when a health answer, a clash rule or a limit says so).
     */
    pharmacyOnlyReview: "always" | "when_flagged";
    /** Categories discount codes never apply to. */
    noDiscounts: readonly MedicineCategory[];
    /**
     * The EU common logo (EU and Irish markets): the link to your entry in your national regulator's
     * register of online sellers, and the official logo image you were given, as a path under /public.
     * Until `image` is set the footer shows a placeholder box. Required before selling medicines in the EU.
     */
    commonLogo: { registerUrl: string | null; image: string | null; alt: string };
  };
  /**
   * How search engines and AI assistants find and read the shop (docs/discoverability.md). Left out: everyone
   * may crawl, the Google feed leaves out age-restricted products and medicines, and IndexNow is off.
   */
  discoverability?: {
    /** Search engines (Googlebot, Bingbot and every other crawler not named below). "block" hides the shop. */
    searchEngines: "allow" | "block";
    /**
     * AI crawlers (GPTBot, ClaudeBot, Claude-SearchBot, PerplexityBot, Google-Extended, Applebot-Extended,
     * CCBot, ...). "allow": all of them. "search-only": the ones that fetch pages to answer a question or
     * cite the shop in AI search, not the ones that collect pages to train models. "block": none of them.
     */
    aiCrawlers: "allow" | "search-only" | "block";
    /**
     * The Google Merchant Center feed (/feeds/google/<market>.xml) leaves out age-restricted products and
     * medicines unless switched on here: Google has its own policies for them, by country.
     */
    googleFeed: Record<string, boolean>;
    /**
     * IndexNow: tell Bing, Yandex, Seznam, Naver and others when a product is published, changed or taken
     * down, through the `indexnow` job. Off by default; the key is made for you (INDEXNOW_KEY sets your own).
     */
    indexNow: boolean;
    /**
     * The shopping MCP server at /api/mcp/shop (docs/mcp.md, "For shoppers' AI assistants"): lets a
     * customer's AI assistant search the catalogue, read products, delivery and policies, and make a cart
     * the customer opens to check out and pay themselves. No sign-in. Off unless set to true.
     */
    shoppingAgents?: boolean;
  };
}

export const shop: ShopConfig = {
  id: "yifshop",
  name: "Yifshop",
  url: "https://example.com",
  tagline: "A small shop, done properly",
  description: "A small online shop with a few good things in it.",
  orderPrefix: "SHOP",
  supportEmail: "hello@example.com",
  markets: ["ie", "uk", "eu", "us"],
  seller: {
    legalName: "Example Trading Ltd",
    address: ["1 Example Street", "Dublin", "Ireland"],
    vatNumber: null,
  },
  timeZone: "Europe/Dublin",
  holdMinutes: 30,
  returnWindowDays: 30,
  home: "catalogue",
  content: {
    heroHighlight: "properly",
    values: [
      {
        icon: "pencil",
        title: "Their name on it",
        body: "Keyrings engraved with any name, up to 20 letters.",
      },
      { icon: "rotate", title: "30 days to return", body: "Changed your mind? Send it back within 30 days." },
      {
        icon: "heart",
        title: "Back soon? We'll say",
        body: "Sold out? Leave your email and we'll tell you when it's back.",
      },
    ],
    story: {
      heading: "Made for small hands and big days out",
      body: "We pick a few sturdy, cheerful things that survive the bottom of a school bag, a muddy campsite and a very enthusiastic owner. Nothing fussy, nothing flimsy.",
      image: { src: "/brand/story.svg", alt: "A notebook covered in crayon doodles beside a camping mug" },
    },
    faq: [
      {
        question: "How much is delivery?",
        answer: "Delivery prices for your country are shown in the cart, before you pay.",
      },
      {
        question: "Can I return something?",
        answer:
          "Yes, within 30 days of delivery: start it from your order page. Things made to your design, like engraved keyrings, can't be returned.",
      },
      {
        question: "What can you engrave?",
        answer:
          "A name of up to 20 letters on the front, and a short line of up to 40 characters on the back, in serif, sans or script lettering.",
      },
    ],
  },
  offlinePayment: {
    enabled: false,
    label: "Bank transfer",
    instructions: [
      "Transfer the total to IBAN IE00 XXXX 0000 0000 0000 00, with your order number as the reference.",
    ],
  },
  expressCheckout: { cart: false, product: false },
  paymentMethods: "cards",
  parcel: { weightGrams: 500, lengthCm: 30, widthCm: 20, heightCm: 10 },
  legal: {
    reviewed: false,
    registrationNumber: null,
    governingLaw: "the laws of Ireland",
    updated: "1 January 2027",
  },
  footerLinks: [
    { label: "Delivery", href: "/legal/delivery" },
    { label: "Returns and refunds", href: "/legal/returns" },
    { label: "Terms of sale", href: "/legal/terms" },
    { label: "Privacy", href: "/legal/privacy" },
  ],
  variantLimits: { maxValuesPerOption: 100, maxVariantsPerProduct: 250 },
  productGridLimit: 500,
  lowStockShown: 5,
  restricted: {
    markets: {},
    ageGate: true,
    warnings: { alcohol: [], tobacco: [], nicotine: [] },
    noDiscounts: [],
  },
  medicines: {
    markets: {},
    pharmacyOnlyReview: "always",
    noDiscounts: [],
    commonLogo: { registerUrl: null, image: null, alt: "EU common logo: check that we are registered" },
  },
  discoverability: {
    searchEngines: "allow",
    aiCrawlers: "allow",
    googleFeed: { restricted: false, medicines: false },
    indexNow: false,
    shoppingAgents: false,
  },
};
