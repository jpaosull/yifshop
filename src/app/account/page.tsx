import Link from "next/link";
import { OrderStatus } from "@/components/checkout/OrderStatus";
import { PANEL, PANEL_TITLE } from "@/components/layout/panel";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireCustomer } from "@/lib/auth/customer";
import { getDb } from "@/lib/db";
import { DEFAULT_MARKET, MARKETS } from "@/lib/markets";
import { formatMoney, money } from "@/lib/money";
import { getCustomerNewsletter } from "@/lib/newsletter";
import { listOrdersForCustomer } from "@/lib/orders/access";
import { formatTimestamp, localeForMarket } from "@/lib/orders/format";
import { listSubscriptionsForCustomer } from "@/lib/subscriptions/customer";
import { cn } from "@/lib/utils";
import { signOutAction } from "./actions";
import { AddPasskeyButton, DeleteAccountForm } from "./forms";
import { NewsletterPreferenceForm } from "./newsletter-form";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function AccountPage() {
  const customer = await requireCustomer("/account");
  const db = getDb();
  const [orders, newsletter, subs] = await Promise.all([
    listOrdersForCustomer(db, customer.id),
    getCustomerNewsletter(db, customer),
    listSubscriptionsForCustomer(db, customer.id),
  ]);
  const running = subs.filter((x) => x.status !== "canceled" && x.status !== "failed").length;

  return (
    <main id="main" className="flex flex-col gap-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[clamp(32px,4.5vw,48px)] leading-none">Your account</h1>
          <p className="mt-2 break-all text-muted-foreground">{customer.email}</p>
        </div>
        <form action={signOutAction}>
          <Button type="submit" variant="outline" size="xl" shape="pill" className="h-11 px-5">
            Sign out
          </Button>
        </form>
      </header>

      <Card role="region" className={PANEL} aria-labelledby="orders">
        <CardHeader>
          <h2
            id="orders"
            data-slot="card-title"
            className={cn("font-heading text-sm leading-snug font-semibold", PANEL_TITLE)}
          >
            Orders
          </h2>
        </CardHeader>
        {orders.length === 0 ? (
          <CardContent>
            <p className="text-muted-foreground">No orders yet.</p>
          </CardContent>
        ) : (
          <Table className="text-base">
            <TableHeader>
              <TableRow>
                <TableHead className="h-11 pl-(--card-spacing)">Order</TableHead>
                <TableHead className="hidden h-11 sm:table-cell">Placed</TableHead>
                <TableHead className="h-11">Status</TableHead>
                <TableHead className="h-11 pr-(--card-spacing) text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((o) => {
                const locale = localeForMarket(o.market);
                return (
                  <TableRow key={o.id}>
                    <TableCell className="py-4 pl-(--card-spacing)">
                      <Link
                        href={`/account/orders/${encodeURIComponent(o.number)}`}
                        className="font-semibold text-foreground underline underline-offset-4"
                      >
                        {o.number}
                      </Link>
                      <span className="block text-sm text-muted-foreground sm:hidden">
                        {formatTimestamp(o.placedAt, locale)}
                      </span>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">
                      {formatTimestamp(o.placedAt, locale)}
                    </TableCell>
                    <TableCell>
                      <OrderStatus status={o.status} />
                    </TableCell>
                    <TableCell className="pr-(--card-spacing) text-right font-semibold tabular-nums">
                      {formatMoney(money(o.totalMinor, o.currency), locale)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      {subs.length > 0 ? (
        <Card role="region" className={PANEL} aria-labelledby="subscriptions">
          <CardHeader>
            <h2
              id="subscriptions"
              data-slot="card-title"
              className={cn("font-heading text-sm leading-snug font-semibold", PANEL_TITLE)}
            >
              Subscriptions
            </h2>
            <CardDescription className="text-base">
              {running === 0
                ? "You have no subscriptions running."
                : `You have ${running} subscription${running === 1 ? "" : "s"} running. Skip a delivery, pause or cancel at any time.`}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/account/subscriptions"
              className="font-semibold text-foreground underline underline-offset-4"
            >
              Manage subscriptions
            </Link>
          </CardContent>
        </Card>
      ) : null}

      <Card role="region" className={PANEL} aria-labelledby="sign-in-methods">
        <CardHeader>
          <h2
            id="sign-in-methods"
            data-slot="card-title"
            className={cn("font-heading text-sm leading-snug font-semibold", PANEL_TITLE)}
          >
            Sign-in
          </h2>
          <CardDescription className="text-base">
            Add a passkey to sign in with your fingerprint, face or device PIN.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AddPasskeyButton />
        </CardContent>
      </Card>

      <Card role="region" className={PANEL} aria-labelledby="newsletter">
        <CardHeader>
          <h2
            id="newsletter"
            data-slot="card-title"
            className={cn("font-heading text-sm leading-snug font-semibold", PANEL_TITLE)}
          >
            Newsletter
          </h2>
          <CardDescription className="text-base">
            {newsletter.status === "subscribed"
              ? `You get news and offers at ${customer.email}${newsletter.since ? `, since ${formatTimestamp(newsletter.since, MARKETS[DEFAULT_MARKET].locale)}` : ""}.`
              : newsletter.status === "pending"
                ? "We've emailed you a link to confirm your sign-up."
                : "You don't get our newsletter. Emails about your orders come either way."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <NewsletterPreferenceForm subscribed={newsletter.status === "subscribed"} />
        </CardContent>
      </Card>

      <Card role="region" className={PANEL} aria-labelledby="your-data">
        <CardHeader>
          <h2
            id="your-data"
            data-slot="card-title"
            className={cn("font-heading text-sm leading-snug font-semibold", PANEL_TITLE)}
          >
            Your data
          </h2>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <p>
            <a href="/api/account/export" className="font-semibold underline underline-offset-4">
              Download a copy of your data
            </a>
          </p>
          <DeleteAccountForm />
        </CardContent>
      </Card>
    </main>
  );
}
