// What the product page says about an age-restricted product: who may buy it, any warning the shop must
// show (shop.config.ts `restricted.warnings`), or why it can't be bought in this market. Pure presentation:
// the cart and checkout check everything again on the server.
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { Market } from "@/lib/markets";
import { RESTRICTED_NOUNS, type RestrictedCategory } from "@/modules/age-restricted/categories";
import { categoryWarnings, restrictedSaleCheck } from "@/modules/age-restricted/rules";

const NOTE = "rounded-2xl border-0 bg-muted p-5 text-foreground";

/** True when the product can't be bought in this market because of its category. */
export function notSoldHere(
  market: Market,
  p: { restricted: RestrictedCategory | null; minAge: number | null },
) {
  return !restrictedSaleCheck(market, p).ok;
}

export function RestrictedNotice({
  market,
  product,
}: {
  market: Market;
  product: { restricted: RestrictedCategory | null; minAge: number | null };
}) {
  const check = restrictedSaleCheck(market, product);
  if (!check.ok) {
    return (
      <Alert role="note" className={NOTE}>
        <AlertTitle className="text-lg font-semibold">Not available in this country</AlertTitle>
        <AlertDescription className="text-[15px]">
          We don&apos;t sell {RESTRICTED_NOUNS[check.category]} here, so this can&apos;t be ordered.
        </AlertDescription>
      </Alert>
    );
  }
  if (check.minimumAge === null) return null;
  const warnings = categoryWarnings(product.restricted);
  return (
    <Alert role="note" className={NOTE}>
      <AlertTitle className="text-lg font-semibold">
        Only for buyers aged {check.minimumAge} or over
      </AlertTitle>
      <AlertDescription className="flex flex-col gap-2 text-[15px]">
        <p>
          At checkout we ask for your date of birth. Whoever receives the parcel may be asked for ID and must
          be {check.minimumAge} or over too.
        </p>
        {warnings.map((w) => (
          <p key={w} className="font-semibold">
            {w}
          </p>
        ))}
      </AlertDescription>
    </Alert>
  );
}
