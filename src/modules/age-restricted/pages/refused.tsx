import type { Metadata } from "next";
import Link from "next/link";
import { Wordmark } from "@/app/_brand/lost";
import { shop } from "@/shop.config";

export const metadata: Metadata = { title: "Sorry", robots: { index: false } };

/**
 * Where "No" on the entry age gate leads (src/modules/age-restricted/components/AgeGateDialog.tsx). Outside the market
 * sections, so the gate isn't shown over it. Nothing is stored: the question is asked again next time.
 */
export function AgeRestrictedPage() {
  return (
    <>
      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-[1320px] items-center px-4 py-3 sm:px-6">
          <Wordmark />
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-[640px] px-4 py-16 text-center sm:px-6 sm:py-24">
        <h1 className="text-[clamp(32px,4.5vw,48px)] leading-none">Sorry, we can&apos;t let you in</h1>
        <p className="mt-6 text-lg leading-snug text-muted-foreground">
          Some of what {shop.name} sells is only for adults, so this shop is only for people old enough to buy
          it. Thank you for being honest with us.
        </p>
        <p className="mt-4 text-base text-muted-foreground">
          Answered by mistake?{" "}
          <Link href="/" className="font-semibold text-foreground underline underline-offset-4">
            Go back and answer again
          </Link>
          .
        </p>
      </main>
    </>
  );
}
