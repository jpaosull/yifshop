// Purchase order statuses as toned pills. The admin kit's StatusBadge doesn't know these, so the tones are
// chosen here from the Badge tones.
import type { PurchaseOrderStatus } from "@/db";
import { Badge, type BadgeTone } from "../_components/ui";

export const PO_STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  draft: "Draft",
  ordered: "Ordered",
  partially_received: "Partly received",
  received: "Received",
  cancelled: "Cancelled",
};

const TONES: Record<PurchaseOrderStatus, BadgeTone> = {
  draft: "neutral",
  ordered: "info",
  partially_received: "warning",
  received: "success",
  cancelled: "critical",
};

export function PoStatusBadge({ status }: { status: PurchaseOrderStatus }) {
  return <Badge tone={TONES[status]}>{PO_STATUS_LABELS[status]}</Badge>;
}

export const isOpen = (status: PurchaseOrderStatus) =>
  status === "ordered" || status === "partially_received";

/** An open order whose expected date has passed. */
export const isOverdue = (po: { status: PurchaseOrderStatus; expectedAt: Date | null }, now = new Date()) =>
  isOpen(po.status) && po.expectedAt !== null && po.expectedAt < now;

/** "2030-01-31" for a date input and plain display. */
export const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "");
