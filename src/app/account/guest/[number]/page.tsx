import { headers } from "next/headers";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { getDb } from "@/lib/db";
import { DEFAULT_MARKET, MARKETS, marketForKey } from "@/lib/markets";
import { getOrderByGuestToken } from "@/lib/orders/access";
import { customerReturnsView } from "@/lib/returns/customer";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { clientIp } from "@/lib/security/request";
import { OrderReturns } from "../../_returns/order-returns";
import { OrderView } from "../../order-view";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

// Guest order link from the order email: /account/guest/<number>?t=<token>.
// The proxy sends Referrer-Policy: no-referrer on this path so the token never leaks.
export default async function GuestOrderPage({ params, searchParams }: PageProps<"/account/guest/[number]">) {
  const { number } = await params;
  const sp = await searchParams;
  const token = typeof sp.t === "string" ? sp.t : "";
  const db = getDb();
  const ip = clientIp(await headers()) ?? "unknown";
  const limited = await rateLimit(db, { key: `guest-order:ip:${ip}`, ...RATE_LIMITS.guestOrderLookupPerIp });
  const order = limited.ok ? await getOrderByGuestToken(db, decodeURIComponent(number), token) : null;

  if (!order) {
    return (
      <main id="main" className="flex flex-col items-center gap-4 py-6 text-center">
        <h1 className="text-[clamp(30px,4vw,44px)] leading-tight">This link doesn&apos;t work any more</h1>
        <p className="max-w-[520px] text-lg text-muted-foreground">
          Order links expire after 30 days. Sign in with the email you ordered with to see all your orders.
        </p>
        <Button
          nativeButton={false}
          render={<Link href="/sign-in" />}
          size="2xl"
          shape="pill"
          className="mt-4 w-full sm:w-auto"
        >
          Sign in
        </Button>
      </main>
    );
  }
  const returns = await customerReturnsView(db, order);
  const locale = (marketForKey(order.market) ?? MARKETS[DEFAULT_MARKET]).locale;
  return (
    <main id="main">
      <OrderView order={order}>
        <OrderReturns view={returns} number={order.number} token={token} locale={locale} />
      </OrderView>
    </main>
  );
}
