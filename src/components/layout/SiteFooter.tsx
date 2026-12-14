import Link from "next/link";
import { LogoMark } from "@/app/_brand/logo";
import { ModuleFooterSlots } from "@/components/modules/slots";
import { Separator } from "@/components/ui/separator";
import { MARKET_CODES, MARKETS, type MarketCode, marketPath } from "@/lib/markets";
import { env } from "@/lib/security/env";
import { cn } from "@/lib/utils";
import { shop } from "@/shop.config";
import { NewsletterSignup } from "./NewsletterSignup";

const link = "inline-block py-1.5 text-foreground no-underline underline-offset-4 hover:underline";
const heading = "font-sans text-[13px] font-semibold uppercase tracking-[0.12em] text-muted-foreground";

/** A footer link from shop.config.ts: a full URL as it is, anything else inside this market's section. */
function footerHref(href: string, market: MarketCode): string {
  return /^(https?:|mailto:)/.test(href) ? href : marketPath(market, href);
}

export function SiteFooter({ market }: { market: MarketCode }) {
  const m = MARKETS[market];
  return (
    <footer className="mt-auto border-t border-border bg-muted">
      <div className="mx-auto w-full max-w-[1200px] px-4 pt-12 pb-10 sm:px-6">
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 text-[15px] md:grid-cols-[1.6fr_1fr_1fr]">
          <div className="col-span-2 md:col-span-1">
            <Link
              href={marketPath(market)}
              className="inline-flex items-center gap-2.5 font-display text-[22px] leading-none font-semibold tracking-[-0.02em] text-foreground no-underline"
            >
              <LogoMark size={24} />
              {shop.name}
            </Link>
            <p className="mt-3 max-w-[340px] text-sm leading-relaxed text-muted-foreground">{shop.tagline}</p>
            <p className="mt-3 text-sm text-muted-foreground">
              Questions?{" "}
              <a
                href={`mailto:${shop.supportEmail}`}
                className="text-foreground underline underline-offset-4"
              >
                {shop.supportEmail}
              </a>
            </p>
            <div className="mt-6">
              <NewsletterSignup market={market} turnstileSiteKey={env.turnstileSiteKey()} />
            </div>
          </div>

          <nav aria-labelledby="footer-shop">
            <h2 id="footer-shop" className={heading}>
              Shop
            </h2>
            <ul className="mt-3">
              <li>
                <Link href={marketPath(market)} className={link}>
                  All products
                </Link>
              </li>
              <li>
                <Link href={marketPath(market, "/cart")} className={link}>
                  Your cart
                </Link>
              </li>
              <li>
                <Link href="/account" className={link}>
                  Your orders
                </Link>
              </li>
              {shop.footerLinks.map((l) => (
                <li key={l.href}>
                  <a href={footerHref(l.href, market)} className={link}>
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          {MARKET_CODES.length > 1 ? (
            <nav aria-labelledby="footer-country">
              <h2 id="footer-country" className={heading}>
                Country
              </h2>
              <ul className="mt-3">
                {MARKET_CODES.map((code) => (
                  <li key={code}>
                    <Link
                      href={marketPath(code)}
                      aria-current={code === market ? "true" : undefined}
                      hrefLang={MARKETS[code].locale}
                      className={cn(link, code === market ? "font-semibold" : "text-muted-foreground")}
                    >
                      {MARKETS[code].name}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
        </div>

        <Separator className="mt-12" />
        <div className="mt-6 flex flex-col gap-2 text-sm leading-relaxed text-muted-foreground md:flex-row md:justify-between md:gap-8">
          <p className="max-w-[640px]">
            {shop.seller.legalName}, {shop.seller.address.join(", ")}
            {shop.seller.vatNumber ? `. VAT ${shop.seller.vatNumber}` : ""}
          </p>
          <p className="md:text-right">
            Shopping in {m.name}. {m.taxNote}.
          </p>
        </div>
        {/* The modules' part of the footer: the EU common logo for medicines. */}
        <ModuleFooterSlots market={m} />
      </div>
    </footer>
  );
}
