import { Badge } from "@/components/ui/badge";
import { backorderLabel, preorderLabel } from "@/lib/catalog/availability";
import type { OptionPair } from "@/lib/catalog/variant-label";
import { intervalPhrase, type SubscriptionIntervalOption } from "@/lib/subscriptions/plan";

/**
 * What the customer chose for one line: the variant, their answers to the product's fields, and a marker
 * when it is a pre-order or on backorder. Shared by the cart, checkout and the order pages. Pass answers from
 * describeAnswers (lib/cart/personalisation).
 */
export function LineDetails({
  variantTitle,
  variantOptions = [],
  answers,
  preorder,
  backorder,
  subscription,
  renewal,
  noReturns,
  allergens,
}: {
  /** "Size: M · Colour: Blue". Empty when the product has only one variant. */
  variantTitle: string;
  /** The same as names and values; when given, each is its own row ("Size" M, "Colour" Blue). */
  variantOptions?: readonly OptionPair[];
  answers: { key: string; label: string; value: string }[];
  /** Set when the line is a pre-order; `expected` is when, in the shop's words, if a date is promised. */
  preorder?: { expected: string | null } | null;
  /** Set when some of the line's units are on backorder (beyond the stock there was). */
  backorder?: { backordered: number; quantity: number; expected: string | null } | null;
  /** Set when the line is a subscription: how often it is delivered. */
  subscription?: SubscriptionIntervalOption | null;
  /** When later deliveries cost more than this one (a sale price): "then €16.20 every 2 weeks". */
  renewal?: string | null;
  /** "This item can't be returned: made to your design" (returnRuleText), when it can't. */
  noReturns?: string | null;
  /** Food: the allergens it contains and may contain (allergenSummary). */
  allergens?: { contains: string[]; mayContain: string[] } | null;
}) {
  if (
    !variantTitle &&
    answers.length === 0 &&
    !preorder &&
    !backorder &&
    !subscription &&
    !noReturns &&
    !allergens
  )
    return null;
  return (
    <div className="flex flex-col gap-2">
      {subscription ? (
        <Badge variant="outline" className="h-auto bg-background px-3 py-1 text-sm font-semibold">
          Subscription, {intervalPhrase(subscription)}
        </Badge>
      ) : null}
      {subscription && renewal ? (
        <p className="text-[15px] text-muted-foreground">Sale price on this delivery, {renewal}.</p>
      ) : null}
      {preorder ? (
        <Badge variant="outline" className="h-auto bg-background px-3 py-1 text-sm font-semibold">
          {preorderLabel(preorder.expected)}
        </Badge>
      ) : null}
      {backorder && backorder.backordered > 0 ? (
        <Badge variant="outline" className="h-auto bg-background px-3 py-1 text-sm font-semibold">
          {backorderLabel(backorder.expected, backorder)}
        </Badge>
      ) : null}
      {variantTitle || answers.length > 0 ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[15px]">
          {variantOptions.length > 0 ? (
            variantOptions.map((o) => (
              <div key={o.name} className="contents">
                <dt className="text-muted-foreground">{o.name}</dt>
                <dd>{o.value}</dd>
              </div>
            ))
          ) : variantTitle ? (
            <div className="contents">
              <dt className="text-muted-foreground">Option</dt>
              <dd>{variantTitle}</dd>
            </div>
          ) : null}
          {answers.map((a) => (
            <div key={a.key} className="contents">
              <dt className="text-muted-foreground">{a.label}</dt>
              <dd className="break-words whitespace-pre-line">{a.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {allergens ? (
        <p className="text-[15px]">
          {allergens.contains.length > 0 ? (
            <>
              Allergens: <strong className="font-semibold">{allergens.contains.join(", ")}</strong>
            </>
          ) : (
            "No main allergens"
          )}
          {allergens.mayContain.length > 0 ? (
            <>
              . May contain: <strong className="font-semibold">{allergens.mayContain.join(", ")}</strong>
            </>
          ) : null}
        </p>
      ) : null}
      {noReturns ? <p className="text-[15px] text-muted-foreground">{noReturns}</p> : null}
    </div>
  );
}
