import { ModuleAdminMarketsCards } from "@/components/modules/slots";
import { requireAdmin } from "@/lib/auth/admin/session";
import { listMarkets } from "@/lib/catalog/markets";
import { getDb } from "@/lib/db";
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
      {/* The modules' part: which age-restricted products each market sells. */}
      <ModuleAdminMarketsCards />
    </Page>
  );
}
