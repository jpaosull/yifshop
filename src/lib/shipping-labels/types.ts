// The label provider interface: what the shop needs from a carrier-label service (Sendcloud, Shippo,
// EasyPost, a carrier's own API). Off until one is configured (SHIPPING_LABEL_PROVIDER); see
// docs/operations.md, "Shipping labels", for how to add a real one.

/** An address as a label provider wants it. `lines` are the street lines; country is ISO 3166-1 alpha-2. */
export type LabelAddress = {
  name: string;
  company?: string;
  lines: string[];
  city: string;
  region?: string;
  postalCode: string;
  country: string;
  phone?: string;
  email?: string;
};

export type Parcel = { weightGrams: number; lengthCm: number; widthCm: number; heightCm: number };

/** What is being sent: one parcel per shipment. `reference` is printed on the label (order number). */
export type LabelShipment = {
  from: LabelAddress;
  to: LabelAddress;
  parcels: Parcel[];
  reference: string;
  /**
   * Age-restricted items inside (alcohol, tobacco, nicotine): buy the carrier's adult-signature / ID-check
   * service, and refuse (throw) when the carrier or service can't do it. `minimumAge` is the recipient's
   * minimum age (18 or 21), when known. Absent for ordinary parcels.
   */
  ageCheck?: { minimumAge: number | null };
};

export type LabelRate = {
  /** The provider's id for this quote, when it has one (some must be bought by rate id). */
  rateId: string | null;
  /** The provider's service code; what is stored and sent when buying. */
  service: string;
  carrier: string;
  /** What staff read, e.g. "Standard (2-3 days)". */
  serviceName: string;
  amountMinor: number;
  currency: string;
  estimatedDays: number | null;
};

export type BoughtLabel = {
  providerLabelId: string;
  carrier: string;
  service: string;
  trackingNumber: string | null;
  /** https only; anything else is dropped. */
  trackingUrl: string | null;
  /** The printable label at the provider (https), or */
  labelUrl: string | null;
  /** ... the file itself, kept in the database and served from the admin. */
  label: { contentType: string; data: Uint8Array } | null;
  costMinor: number | null;
  currency: string | null;
};

export interface LabelProvider {
  /** Registry name, stored on each label. */
  readonly name: string;
  quote(shipment: LabelShipment): Promise<LabelRate[]>;
  /**
   * Buy a label. Must be idempotent on `idempotencyKey`: asked again with the same key (after a timeout),
   * the provider returns the label it already made instead of a second one. Adapters for providers without
   * idempotency keys must look the key up (it is also sent as the shipment's external reference) first.
   */
  buy(args: {
    service: string;
    rateId?: string | null;
    shipment: LabelShipment;
    idempotencyKey: string;
  }): Promise<BoughtLabel>;
  /** Cancel a label that won't be used (refunded by most carriers if unused). Safe to call twice. */
  void(providerLabelId: string): Promise<void>;
}

export class LabelProviderError extends Error {
  constructor(
    message: string,
    /**
     * True when it isn't known whether the provider acted (timeout, connection dropped, its server error):
     * the label may exist, so the purchase is kept and retried with the same key. False for a definite
     * refusal (bad address, unknown service, auth): nothing was bought.
     */
    readonly ambiguous = false,
  ) {
    super(message);
  }
}
