import { Alert, AlertDescription } from "@/components/ui/alert";

/** Statuses in which a pre-order is still waiting to be sent. */
const WAITING = ["awaiting_payment", "paid", "awaiting_checks", "held", "processing"];

/**
 * Shown on an order that has a pre-order in it and hasn't been sent yet: tells the customer nothing is
 * wrong, the parcel is waiting for the pre-ordered item.
 */
export function PreorderNote({
  status,
  lines,
}: {
  /** The order's status (src/lib/orders/status.ts). */
  status: string;
  lines: { preorder: boolean; expected: string | null }[];
}) {
  const waitingFor = lines.filter((l) => l.preorder);
  if (waitingFor.length === 0 || !WAITING.includes(status)) return null;
  const expected = waitingFor.find((l) => l.expected)?.expected;
  const mixed = lines.length > waitingFor.length;
  return (
    <Alert className="rounded-2xl border-0 bg-muted p-5">
      <AlertDescription className="text-[17px] leading-snug text-foreground">
        <strong className="font-semibold">
          {mixed ? "Your order includes a pre-order" : "This is a pre-order"}
          {expected ? `, expected ${expected}` : ""}.
        </strong>{" "}
        {mixed ? "We send everything together as soon as it is ready" : "We send it as soon as it is ready"},
        and email you when it is on its way.
      </AlertDescription>
    </Alert>
  );
}
