import Link from "next/link";
import type { ClosedReason } from "@/lib/checkout/config";
import { type Market, type MarketKey, marketPath } from "@/lib/markets";
import { env } from "@/lib/security/env";
import { WaitlistForm } from "./WaitlistForm";

const WHERE: Record<MarketKey, string> = {
  IE: "in Ireland",
  GB: "in the UK",
  US: "in the United States",
  EU: "across the EU",
};

/** The friendly closed state for cart and checkout (kill switch off, market closed, UK VAT pending). */
export function OpeningSoon({
  market,
  reason,
  source,
}: {
  market: Market;
  reason: ClosedReason;
  source: "cart" | "checkout";
}) {
  const where = WHERE[market.key];
  return (
    <main id="main" className="bg-muted px-4 py-12 sm:px-6 sm:py-20">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-5">
        <h1 className="text-[clamp(32px,4.5vw,52px)] leading-none">We&apos;re opening soon</h1>
        <p className="max-w-[620px] text-lg leading-snug sm:text-xl">
          {reason === "switched_off"
            ? "We're putting the finishing touches to the shop. Leave your email and we'll tell you the day orders open."
            : `We're not taking orders ${where} just yet. Leave your email and we'll tell you as soon as we are.`}
        </p>
        <WaitlistForm country={market.key} source={source} turnstileSiteKey={env.turnstileSiteKey()} />
        <p className="text-base text-muted-foreground">
          Meanwhile,{" "}
          <Link
            href={marketPath(market.code)}
            className="font-semibold text-foreground underline underline-offset-4"
          >
            have a look around the shop
          </Link>
          .
        </p>
      </div>
    </main>
  );
}
