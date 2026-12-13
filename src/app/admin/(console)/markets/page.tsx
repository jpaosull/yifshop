import { requireAdmin } from "@/lib/auth/admin/session";
import { listMarkets } from "@/lib/catalog/markets";
import { getDb } from "@/lib/db";
import { getRestrictedPaymentProvider } from "@/lib/payments/restricted/registry";
import { RESTRICTED_LABELS } from "@/lib/restricted/categories";
import { restrictedSalesOverview } from "@/lib/restricted/rules";
import { env } from "@/lib/security/env";
import { shop } from "@/shop.config";
import { Badge, DescriptionList, Page, Section } from "../_components/ui";
import { MarketToggle } from "./market-toggle";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function AdminMarketsPage() {
  await requireAdmin("markets:write");
  const markets = await listMarkets(getDb());
  return (
    <Page
      title="Markets"
      subtitle="A market opens only when its tax setup is ready. Every change is recorded in the audit log."
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {markets.map((m) => (
          <Section
            key={m.code}
            title={`${m.name} (${m.code})`}
            action={<Badge tone={m.enabled ? "success" : "neutral"}>{m.enabled ? "Open" : "Closed"}</Badge>}
            footer={<MarketToggle code={m.code} name={m.name} enabled={m.enabled} />}
          >
            <DescriptionList
              items={[
                { term: "Currency", description: m.currency },
                {
                  term: "Prices",
                  description: m.taxMode === "inclusive" ? "VAT included" : "Tax added at checkout",
                },
              ]}
            />
          </Section>
        ))}
      </div>
      <RestrictedOverview />
    </Page>
  );
}

/**
 * Age-restricted products per market, read from shop.config.ts `restricted` and the legal defaults in
 * src/lib/markets.ts. Changed in code, not here: switching a category on is a legal decision
 * (docs/restricted-products.md).
 */
function RestrictedOverview() {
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
            { term: "Age check provider", description: env.ageVerificationProvider() },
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
