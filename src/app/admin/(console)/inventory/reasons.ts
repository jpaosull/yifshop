// Labels and tones for stock movement reasons, shared by the inventory and location screens.
import type { StockMovementReason } from "@/db";
import type { BadgeTone } from "../_components/ui";

const LABELS: Record<StockMovementReason, string> = {
  opening_balance: "Opening balance",
  allocate: "Committed to order",
  release: "Released",
  fulfil: "Shipped",
  adjustment: "Adjustment",
  count: "Count",
  transfer_out: "Transfer out",
  transfer_in: "Transfer in",
  po_receive: "Received from supplier",
  return_restock: "Return restocked",
  write_off: "Write-off",
};

export const reasonLabel = (r: StockMovementReason) => LABELS[r];

export function reasonTone(r: StockMovementReason): BadgeTone {
  switch (r) {
    case "po_receive":
    case "return_restock":
    case "transfer_in":
      return "success";
    case "write_off":
      return "critical";
    case "adjustment":
    case "count":
      return "warning";
    case "allocate":
    case "release":
    case "fulfil":
    case "transfer_out":
      return "info";
    default:
      return "neutral";
  }
}
