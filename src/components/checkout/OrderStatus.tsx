// An order's status as a small label, for the order pages. Pure presentation.
import { Badge } from "@/components/ui/badge";

const LABELS: Record<string, string> = {
  awaiting_payment: "Awaiting payment",
  paid: "Paid",
  awaiting_checks: "Being checked",
  held: "On hold",
  processing: "Being prepared",
  shipped: "Shipped",
  delivered: "Delivered",
  cancelled: "Cancelled",
  refunded: "Refunded",
  exception: "Being checked",
};

// Tokens only: the status tones belong to the admin, so the storefront reads state from badge weight.
const VARIANTS: Record<string, "default" | "secondary" | "outline"> = {
  awaiting_payment: "outline",
  awaiting_checks: "outline",
  exception: "outline",
  shipped: "default",
  delivered: "default",
};

export function orderStatusLabel(status: string): string {
  return LABELS[status] ?? status.replaceAll("_", " ");
}

export function OrderStatus({ status }: { status: string }) {
  return (
    <Badge variant={VARIANTS[status] ?? "secondary"} className="h-7 px-3 text-sm font-semibold">
      {orderStatusLabel(status)}
    </Badge>
  );
}
