"use client";
// The phone menu: one button in the header that opens a sheet with the links wide screens show in the
// header itself (the shop, the visitor's orders and the countries).
import { MenuIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { MARKET_CODES, MARKETS, type MarketCode, marketPath } from "@/lib/markets";
import { cn } from "@/lib/utils";

const item =
  "flex min-h-12 items-center justify-between border-b border-border py-3 text-[17px] font-semibold text-foreground no-underline";

export function MobileMenu({ market }: { market: MarketCode }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  const links: [string, string][] = [
    [marketPath(market), "Shop"],
    [marketPath(market, "/cart"), "Your cart"],
    ["/account", "Your orders"],
  ];

  return (
    <div className="md:hidden">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger render={<Button variant="ghost" size="icon" shape="pill" className="-ml-2 size-10" />}>
          <MenuIcon />
          <span className="sr-only">Menu</span>
        </SheetTrigger>
        <SheetContent side="left" className="w-4/5 max-w-sm overflow-y-auto">
          <SheetHeader>
            <SheetTitle className="text-lg font-semibold">Menu</SheetTitle>
          </SheetHeader>
          <nav aria-label="Menu" className="px-4 pb-6">
            <ul>
              {links.map(([href, label]) => (
                <li key={href}>
                  <Link href={href} onClick={close} className={item}>
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
            {MARKET_CODES.length > 1 ? (
              <>
                <p className="mt-6 text-[13px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                  Delivering to
                </p>
                <ul className="mt-1 flex flex-wrap gap-x-5">
                  {MARKET_CODES.map((code) => (
                    <li key={code}>
                      <Link
                        href={marketPath(code)}
                        onClick={close}
                        aria-current={code === market ? "true" : undefined}
                        hrefLang={MARKETS[code].locale}
                        className={cn(
                          "inline-block py-2.5 text-[15px] underline-offset-4",
                          code === market
                            ? "font-semibold text-foreground underline"
                            : "text-muted-foreground no-underline",
                        )}
                      >
                        {MARKETS[code].name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </nav>
        </SheetContent>
      </Sheet>
    </div>
  );
}
