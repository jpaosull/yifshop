// The admin Markets page's age-restricted card (src/components/modules/slots.tsx).
import { Badge, DescriptionList, Section } from "@/app/admin/(console)/_components/ui";
import { env } from "@/lib/security/env";
import { shop } from "@/shop.config";
import { RESTRICTED_LABELS } from "../categories";
import { getRestrictedPaymentProvider } from "../payments/registry";
import { restrictedSalesOverview } from "../rules";

/**
 * Age-restricted products per market, read from shop.config.ts `restricted` and the legal defaults in
 * src/modules/age-restricted/markets.ts. Changed in code, not here: switching a category on is a legal decision
 * (docs/restricted-products.md).
 */
export function RestrictedOverview() {
  const overview = restrictedSalesOverview();
  const provider = getRestrictedPaymentProvider();
  return (
    <Section
      title="Age-restricted products"
      description="Alcohol, tobacco and vapes are off in every market until switched on in src/shop.config.ts (restricted.markets), and only where you hold the licences. See docs/restricted-products.md."
    >
      <div className="flex flex-col gap-4">
        <DescriptionList
          items={[
            {
              term: "Payments",
              description: provider
                ? `Restricted-goods provider: ${provider.name}`
                : shop.offlinePayment.enabled
                  ? "No restricted-goods provider: offline payment only"
                  : "No restricted-goods provider and no offline payment: these can't be paid for",
            },
            { term: "Age check provider", description: env.providerChoice("AGE_VERIFICATION_PROVIDER") },
            { term: "Entry age gate", description: shop.restricted.ageGate ? "On" : "Off" },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          {overview.map((m) => (
            <div key={m.market.code} className="flex flex-col gap-2 rounded-lg border border-border p-3">
              <p className="text-sm font-semibold">{m.market.name}</p>
              <DescriptionList
                items={[
                  ...m.categories.map((c) => ({
                    term: RESTRICTED_LABELS[c.category],
                    description: c.sold ? (
                      <Badge tone="warning">Sold, {c.minimumAge}+</Badge>
                    ) : (
                      <Badge tone="neutral">Not sold (age {c.minimumAge})</Badge>
                    ),
                  })),
                  {
                    term: "Alcohol minimum price",
                    description: m.alcoholMinimumPrice
                      ? `${m.alcoholMinimumPrice.minorPerGram} minor units per gram (${m.alcoholMinimumPrice.source})`
                      : "None enforced",
                  },
                ]}
              />
            </div>
          ))}
        </div>
      </div>
    </Section>
  );
}
