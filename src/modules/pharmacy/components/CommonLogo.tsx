// The EU common logo for online sellers of medicines (Directive 2001/83/EC, art. 85c): shown on every page
// of a market that must have it once medicines are on there, linking to the shop's entry in its national
// regulator's register (shop.config.ts `medicines.commonLogo`). The template ships no logo image: the
// official one comes from your regulator with your registration and goes in /public. Until it is set this
// shows a placeholder box, and `pnpm launch:check` says so.

import type { MarketCode } from "@/lib/markets";
import { commonLogoNeeded, medicineSettings } from "@/modules/pharmacy/rules";

export function CommonLogo({ market }: { market: MarketCode }) {
  if (!commonLogoNeeded(market)) return null;
  const { registerUrl, image, alt } = medicineSettings().commonLogo;
  const slot = image ? (
    // A fixed-size official asset from /public: a plain img keeps it exactly as issued.
    // biome-ignore lint/performance/noImgElement: the official logo must be shown as issued, unoptimised.
    <img src={image} alt={alt} width={120} height={100} className="h-[100px] w-auto" />
  ) : (
    <span className="flex h-[100px] w-[120px] items-center justify-center rounded-md border border-dashed border-border p-2 text-center text-xs text-muted-foreground">
      EU common logo goes here
    </span>
  );
  return (
    <div className="mt-6 flex items-center gap-4 text-sm text-muted-foreground">
      {registerUrl ? (
        <a href={registerUrl} target="_blank" rel="noopener noreferrer" aria-label={alt}>
          {slot}
        </a>
      ) : (
        slot
      )}
      <p className="max-w-[360px]">
        We are registered to sell medicines online.{" "}
        {registerUrl ? "Click the logo to check our registration." : null}
      </p>
    </div>
  );
}
