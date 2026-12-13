import Link from "next/link";
import { Suspense } from "react";
import { shop } from "@/shop.config";
import { LogoMark } from "./logo";
import { WayBack, WayBackHere } from "./market-links";

/** The logo: the mark and the shop's name, as in the site header. */
export function Wordmark() {
  return (
    <Link
      href="/"
      className="flex items-center gap-2.5 font-display text-[22px] leading-none font-semibold tracking-[-0.02em] text-foreground no-underline"
    >
      <LogoMark />
      {shop.name}
    </Link>
  );
}

/** The body of every 404: what happened and the ways back. */
export function Lost() {
  return (
    <main id="main" className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-16 sm:px-6 sm:py-24">
      <div className="max-w-[560px]">
        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Page not found
        </p>
        <h1 className="mt-3 text-[40px] leading-[1.05] sm:text-[56px]">We can&apos;t find that page.</h1>
        <p className="mt-5 text-lg leading-relaxed text-muted-foreground">
          The link may be old or mistyped, or the product is no longer sold.
        </p>
        <div className="mt-9">
          <Suspense fallback={<WayBack market={null} />}>
            <WayBackHere />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
