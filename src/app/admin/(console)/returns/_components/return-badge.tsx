// A return's status as a toned pill (admin).
import { RETURN_STATUS_LABELS, type ReturnStatus } from "@/lib/returns/status";
import { Badge, type BadgeTone } from "../../_components/ui";

const TONES: Record<ReturnStatus, BadgeTone> = {
  requested: "warning",
  approved: "info",
  received: "warning",
  refunded: "success",
  closed: "neutral",
  rejected: "neutral",
  cancelled: "neutral",
};

export function ReturnBadge({ status }: { status: ReturnStatus }) {
  return <Badge tone={TONES[status]}>{RETURN_STATUS_LABELS[status]}</Badge>;
}
