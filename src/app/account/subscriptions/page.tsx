import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { PANEL } from "@/components/layout/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { requireCustomer } from "@/lib/auth/customer";
import { getDb } from "@/lib/db";
import { formatMoney, money } from "@/lib/money";
import { formatTimestamp, localeForMarket } from "@/lib/orders/format";
import {
  intervalPhrase,
  listSubscriptionsForCustomer,
  SUBSCRIPTION_STATUS_LABELS,
} from "@/lib/subscriptions";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function SubscriptionsPage() {
  const customer = await requireCustomer("/account/subscriptions");
  const subs = await listSubscriptionsForCustomer(getDb(), customer.id);
  return (
    <main id="main" className="flex flex-col gap-6">
      <Button
        nativeButton={false}
        render={<Link href="/account" />}
        variant="ghost"
        className="-ml-2 w-fit text-[15px] font-semibold text-muted-foreground"
      >
        <ArrowLeftIcon data-icon="inline-start" />
        Your account
      </Button>
      <h1 className="text-[clamp(32px,4.5vw,48px)] leading-none">Subscriptions</h1>
      {subs.length === 0 ? (
        <p className="text-muted-foreground">You don&apos;t have any subscriptions.</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {subs.map((s) => {
            const locale = localeForMarket(s.market);
            return (
              <li key={s.id}>
                <Card className={PANEL}>
                  <CardContent className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <Link
                        href={`/account/subscriptions/${s.id}`}
                        className="text-lg font-semibold underline underline-offset-4"
                      >
                        {s.quantity} × {s.title}
                      </Link>
                      <Badge
                        variant={s.status === "active" ? "default" : "secondary"}
                        className="h-7 px-3 text-sm"
                      >
                        {SUBSCRIPTION_STATUS_LABELS[s.status]}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">
                      {formatMoney(money(s.perDeliveryMinor, s.currency), locale)}, delivered{" "}
                      {intervalPhrase(s.interval)}
                      {s.status === "active" && s.nextRenewalAt
                        ? `. Next delivery ${formatTimestamp(s.nextRenewalAt, locale)}`
                        : ""}
                    </p>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
