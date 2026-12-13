// Return (RMA) states, the moves between them, and the words customers and staff read. Pure: no database.
import {
  type ReturnReason,
  type ReturnStatus,
  returnCondition,
  returnDisposition,
  returnReason,
  returnStatus,
} from "@/db";

export type { ReturnReason, ReturnStatus };
export type ReturnCondition = (typeof returnCondition.enumValues)[number];
export type ReturnDisposition = (typeof returnDisposition.enumValues)[number];

export const RETURN_STATUSES = returnStatus.enumValues;
export const RETURN_REASONS = returnReason.enumValues;
export const RETURN_CONDITIONS = returnCondition.enumValues;
export const RETURN_DISPOSITIONS = returnDisposition.enumValues;

/** docs/operations.md: requested -> approved | rejected | cancelled; approved -> received | cancelled; ... */
const ALLOWED: Record<ReturnStatus, readonly ReturnStatus[]> = {
  requested: ["approved", "rejected", "cancelled"],
  approved: ["received", "cancelled"],
  rejected: [],
  received: ["refunded", "closed"],
  refunded: ["closed"],
  closed: [],
  cancelled: [],
};

export function canMoveReturn(from: ReturnStatus, to: ReturnStatus): boolean {
  return ALLOWED[from].includes(to);
}

/** Returns still in progress: their units count against what can be returned again. */
export const OPEN_RETURN_STATUSES = ["requested", "approved"] as const satisfies readonly ReturnStatus[];

export const RETURN_STATUS_LABELS: Record<ReturnStatus, string> = {
  requested: "Requested",
  approved: "Approved",
  rejected: "Declined",
  received: "Received",
  refunded: "Refunded",
  closed: "Closed",
  cancelled: "Cancelled",
};

export const RETURN_REASON_LABELS: Record<ReturnReason, string> = {
  damaged: "Arrived damaged",
  defective: "Faulty",
  wrong_item: "Wrong item sent",
  not_as_described: "Not as described",
  size_or_fit: "Size or fit",
  no_longer_needed: "No longer needed",
  arrived_late: "Arrived too late",
  other: "Something else",
};

export const RETURN_CONDITION_LABELS: Record<ReturnCondition, string> = {
  unopened: "Unopened",
  as_new: "As new",
  used: "Used",
  damaged: "Damaged",
};

export const RETURN_DISPOSITION_LABELS: Record<ReturnDisposition, string> = {
  restock: "Back into stock",
  write_off: "Write off",
};

/** What each action is allowed from, for the screens. */
export function returnActionsFor(status: ReturnStatus) {
  return {
    approve: canMoveReturn(status, "approved"),
    reject: canMoveReturn(status, "rejected"),
    receive: canMoveReturn(status, "received"),
    refund: canMoveReturn(status, "refunded"),
    close: canMoveReturn(status, "closed"),
    cancel: canMoveReturn(status, "cancelled"),
  };
}
