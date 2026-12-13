import { ExternalLinkIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { lineTitle } from "@/lib/catalog";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { ORDER_STATUS_LABELS } from "@/lib/orders/status";
import {
  customerActionsFor,
  getSubscriptionAdmin,
  intervalLabel,
  percentLabel,
  planOf,
} from "@/lib/subscriptions";
import { ActionForm } from "../../_components/action-form";
import { DescriptionList, dateTime, Page, PageColumns, Section, StatusBadge } from "../../_components/ui";
import { SubscriptionBadge } from "../_components/subscription-badge";
import {
  cancelSubscriptionAction,
  pauseSubscriptionAction,
  resumeSubscriptionAction,
  retryStartAction,
} from "../actions";

export const instant = false;

export default async function SubscriptionPage({
  params,
}: PageProps<"/admin/subscriptions/[subscriptionId]">) {
  const { admin } = await requireAdmin("subscriptions:read");
  const { subscriptionId } = await params;
  const s = await getSubscriptionAdmin(getDb(), subscriptionId);
  if (!s) notFound();
  const canManage = can(admin.role, "subscriptions:manage");
  const allowed = customerActionsFor(s.status);
  const money = (minor: number) => displayMinor(minor, s.currency);
  const hidden = <input type="hidden" name="id" value={s.id} />;
  const a = s.shippingAddress;
  const address = [a.name, a.line1, a.line2, a.city, a.region, a.postalCode, a.country, a.phone].filter(
    (x): x is string => Boolean(x),
  );

  return (
    <Page
      title={lineTitle(s.title, s.variantTitle)}
      back={{ href: "/admin/subscriptions", label: "Subscriptions" }}
      badges={<SubscriptionBadge status={s.status} />}
      subtitle={`${intervalLabel(planOf(s))} · started ${dateTime(s.createdAt)} (${s.market})`}
      secondaryActions={
        s.stripeUrl ? (
          <Button
            variant="outline"
            nativeButton={false}
            render={<a href={s.stripeUrl} target="_blank" rel="noopener noreferrer" />}
          >
            Open in Stripe
            <ExternalLinkIcon data-icon="inline-end" />
          </Button>
        ) : null
      }
    >
      <PageColumns
        aside={
          <>
            <Section title="Customer">
              <DescriptionList
                items={[
                  { term: "Email", description: s.email },
                  {
                    term: "Account",
                    description: s.customer ? (
                      <Link
                        className="font-medium hover:underline"
                        href={`/admin/customers/${s.customer.id}`}
                      >
                        {s.customer.name || "View customer"}
                      </Link>
                    ) : (
                      "Deleted"
                    ),
                  },
                ]}
              />
            </Section>
            <Section title="Ship to">
              <address className="flex flex-col text-sm not-italic">
                {address.map((line) => (
                  <span key={line}>{line}</span>
                ))}
              </address>
            </Section>
            {canManage ? (
              <Section title="Actions">
                <div className="flex flex-col gap-3">
                  {s.status === "failed" || (s.status === "pending" && s.lastError) ? (
                    <ActionForm
                      action={retryStartAction}
                      submit="Start in Stripe again"
                      confirm="Try to start this subscription in Stripe again? If an earlier try went through, that subscription is used instead of making a second one."
                    >
                      {hidden}
                    </ActionForm>
                  ) : null}
                  {allowed.pause ? (
                    <ActionForm
                      action={pauseSubscriptionAction}
                      submit="Pause"
                      confirm="Pause this subscription? Nothing is charged or sent until it is resumed. The customer is emailed."
                    >
                      {hidden}
                    </ActionForm>
                  ) : null}
                  {allowed.resume ? (
                    <ActionForm
                      action={resumeSubscriptionAction}
                      submit="Resume"
                      confirm="Resume this subscription? Renewals start again at the end of the current period. The customer is emailed."
                    >
                      {hidden}
                    </ActionForm>
                  ) : null}
                  {allowed.cancel || s.status === "pending" || s.status === "failed" ? (
                    <ActionForm
                      action={cancelSubscriptionAction}
                      submit="Cancel subscription"
                      danger
                      confirm="Cancel this subscription now? No more renewals are charged or sent; nothing already paid is refunded. This can't be undone."
                    >
                      {hidden}
                    </ActionForm>
                  ) : null}
                  {s.status === "canceled" ? (
                    <p className="text-sm text-muted-foreground">Cancelled {dateTime(s.canceledAt)}.</p>
                  ) : null}
                </div>
              </Section>
            ) : null}
          </>
        }
      >
        {s.lastError && (s.status === "failed" || s.status === "pending") ? (
          <Alert variant="destructive">
            <AlertDescription>
              {s.status === "failed" ? "Stripe refused to start it: " : "Not confirmed in Stripe yet: "}
              {s.lastError}
            </AlertDescription>
          </Alert>
        ) : null}
        {s.exceptions.length > 0 ? (
          <Section
            title="Exceptions"
            action={
              <Link href="/admin/exceptions" className="text-sm font-medium hover:underline">
                Exceptions queue
              </Link>
            }
          >
            <ul className="flex flex-col gap-2 text-sm">
              {s.exceptions.map((e) => (
                <li key={e.id}>
                  <StatusBadge status={e.status} /> {e.message}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
        <Section title="Each delivery">
          <DescriptionList
            items={[
              {
                term: "Item",
                description: `${s.quantity} × ${lineTitle(s.title, s.variantTitle)} (${s.sku})`,
              },
              {
                term: "Price",
                description: `${money(s.unitPriceMinor)} each${s.discountBp > 0 ? `, ${percentLabel(s.discountBp)} subscribe & save` : ""}`,
              },
              {
                term: "Delivery",
                description: s.shippingMinor > 0 ? `${money(s.shippingMinor)} (${s.shippingMethod})` : "Free",
              },
              ...(s.taxMinor > 0 ? [{ term: "Tax added", description: money(s.taxMinor) }] : []),
              {
                term: "Charged",
                description: (
                  <span className="font-semibold tabular-nums">
                    {money(s.perDeliveryMinor)} {intervalLabel(planOf(s)).toLowerCase()}
                  </span>
                ),
              },
              {
                term: "Next renewal",
                description:
                  s.status === "paused"
                    ? `Paused since ${dateTime(s.pausedAt)}`
                    : s.nextRenewalAt
                      ? dateTime(s.nextRenewalAt)
                      : "None",
              },
            ]}
          />
          <p className="mt-3 text-xs text-muted-foreground">
            The price is fixed in Stripe for the life of the subscription. Discount codes applied to the first
            order only.
          </p>
        </Section>
        <Section title="Orders" flush>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-(--card-spacing)">Order</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Placed</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="pr-(--card-spacing) text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.orders.map((o) => (
                <TableRow key={o.id}>
                  <TableCell className="pl-(--card-spacing)">
                    <Link href={`/admin/orders/${o.id}`} className="font-semibold hover:underline">
                      {o.number}
                    </Link>
                  </TableCell>
                  <TableCell>{o.kind === "first" ? "First order" : "Renewal"}</TableCell>
                  <TableCell className="whitespace-nowrap">{dateTime(o.placedAt)}</TableCell>
                  <TableCell>
                    <StatusBadge status={o.status} label={ORDER_STATUS_LABELS[o.status]} />
                  </TableCell>
                  <TableCell className="pr-(--card-spacing) text-right tabular-nums">
                    {displayMinor(o.totalMinor, o.currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      </PageColumns>
    </Page>
  );
}
