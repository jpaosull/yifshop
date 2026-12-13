import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { requireCustomer } from "@/lib/auth/customer";
import { getDb } from "@/lib/db";
import { DEFAULT_MARKET, MARKETS, marketForKey } from "@/lib/markets";
import { getOrderForCustomer } from "@/lib/orders/access";
import { customerReturnsView } from "@/lib/returns/customer";
import { OrderReturns } from "../../_returns/order-returns";
import { OrderView } from "../../order-view";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function CustomerOrderPage({ params }: PageProps<"/account/orders/[number]">) {
  const { number } = await params;
  const customer = await requireCustomer(`/account/orders/${number}`);
  // Scoped to the signed-in customer: someone else's order number gives the same 404 as a missing one.
  const db = getDb();
  const order = await getOrderForCustomer(db, customer.id, decodeURIComponent(number));
  if (!order) notFound();
  const returns = await customerReturnsView(db, order);
  const locale = (marketForKey(order.market) ?? MARKETS[DEFAULT_MARKET]).locale;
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
      <OrderView order={order}>
        <OrderReturns view={returns} number={order.number} locale={locale} />
      </OrderView>
    </main>
  );
}
