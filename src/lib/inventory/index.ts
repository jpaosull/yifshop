// Inventory core: multi-location stock levels, the append-only movement ledger, order allocation,
// transfers, counts and adjustments, receipts with weighted-average cost. UI-free; every change runs in
// the caller's transaction and locks the variant rows first. docs/operations.md describes the flows.
export {
  allocateOrder,
  fulfilLine,
  type LineAllocation,
  lineAllocations,
  moveAllocation,
  releaseLine,
  releaseOrder,
  releaseVariantCommitments,
} from "./allocation";
export {
  applyMovement,
  defaultLocationId,
  freeToSell,
  InventoryError,
  isTracked,
  type Level,
  type LockedVariant,
  lockVariant,
  lockVariants,
  type MovementInput,
  type MovementResult,
  must,
  readLevel,
  refreshStockCache,
} from "./core";
export {
  createLocation,
  ensureDefaultLocation,
  type LocationInput,
  listLocations,
  setDefaultLocation,
  updateLocation,
} from "./locations";
export { availableToSell, listMovements, locationLevels, lowStock, variantLevels } from "./queries";
export {
  adjustStock,
  countStock,
  MAX_STOCK,
  type ReceiveResult,
  receiveStock,
  restockReturn,
  setAvailable,
  setHeldBack,
  stopTracking,
  weightedAverageCost,
} from "./stock";
export {
  cancelTransfer,
  createTransfer,
  getTransfer,
  listTransfers,
  receiveTransfer,
  sendTransfer,
  type TransferLineInput,
} from "./transfers";
