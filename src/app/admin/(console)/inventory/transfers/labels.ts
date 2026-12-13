import type { StockTransferStatus } from "@/db";

export const TRANSFER_STATUS_LABELS: Record<StockTransferStatus, string> = {
  draft: "Draft",
  in_transit: "In transit",
  received: "Received",
  cancelled: "Cancelled",
};
