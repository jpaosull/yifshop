// Click and collect on the order page: where and when it is collected, who collects, and the two steps.
// "Ready for collection" makes the order ready at its point (one shipment from there, no carrier) and emails
// the customer the point, hours and instructions; "Collected" completes it (and starts the return window).

import { ActionForm } from "../../_components/action-form";
import { DescriptionList, Section } from "../../_components/ui";
import { markDeliveredAction, markShippedAction } from "../actions";

export function CollectionCard({
  orderId,
  point,
  name,
  phone,
  due,
  unsent,
  canReady,
  canCollect,
  notYet = null,
}: {
  orderId: string;
  point: { name: string; addressLines: string[] } | null;
  name: string | null;
  phone: string | null;
  due: string | null;
  /** Items not made ready yet. */
  unsent: number;
  canReady: boolean;
  canCollect: boolean;
  /** Why it can't be made ready yet (the customer's change window, checks). */
  notYet?: string | null;
}) {
  return (
    <Section
      title="Collection"
      description={
        unsent > 0 ? `${unsent} ${unsent === 1 ? "item" : "items"} to get ready` : "Everything is ready"
      }
    >
      <div className="flex flex-col gap-4">
        <DescriptionList
          items={[
            {
              term: "Collect from",
              description: point ? [point.name, ...point.addressLines].join(", ") : "Unknown location",
            },
            {
              term: "Collected by",
              description: [name, phone].filter(Boolean).join(", ") || "No name given",
            },
            ...(due ? [{ term: "Collection day", description: due }] : []),
          ]}
        />
        {canReady && unsent > 0 ? (
          <ActionForm
            action={markShippedAction}
            submit="Ready for collection"
            confirm="Mark everything ready at the collection point and email the customer where and when to collect it?"
          >
            <input type="hidden" name="orderId" value={orderId} />
            <p className="text-sm text-muted-foreground">
              Takes the items off the shelf at the collection point and emails the customer the address,
              opening hours and instructions.
            </p>
          </ActionForm>
        ) : null}
        {!canReady && unsent > 0 && notYet ? (
          <p className="text-sm text-muted-foreground">Can&rsquo;t be made ready yet. {notYet}</p>
        ) : null}
        {canCollect ? (
          <ActionForm action={markDeliveredAction} submit="Collected">
            <input type="hidden" name="orderId" value={orderId} />
            <p className="text-sm text-muted-foreground">
              The customer has collected it. Completes the order and starts their return window.
            </p>
          </ActionForm>
        ) : null}
      </div>
    </Section>
  );
}
