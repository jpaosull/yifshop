import type { SubscriptionStatus } from "@/lib/subscriptions/plan";
import { SUBSCRIPTION_STATUS_LABELS } from "@/lib/subscriptions/plan";
import { Badge, type BadgeTone } from "../../_components/ui";

const TONE: Record<SubscriptionStatus, BadgeTone> = {
  pending: "warning",
  active: "success",
  paused: "neutral",
  past_due: "warning",
  canceled: "neutral",
  failed: "critical",
};

export function SubscriptionBadge({ status }: { status: SubscriptionStatus }) {
  return <Badge tone={TONE[status]}>{SUBSCRIPTION_STATUS_LABELS[status]}</Badge>;
}
