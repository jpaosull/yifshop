// A label provider that makes up its labels: deterministic, no network. Used by the tests and, locally,
// with SHIPPING_LABEL_PROVIDER=fake to try the flow. Never in production (the registry refuses it).
import { createHash } from "node:crypto";
import {
  type BoughtLabel,
  type LabelProvider,
  LabelProviderError,
  type LabelRate,
  type LabelShipment,
} from "./types";

const SERVICES = [
  { service: "fake_standard", serviceName: "Standard", base: 450, perKg: 120, days: 3 },
  { service: "fake_express", serviceName: "Express", base: 950, perKg: 200, days: 1 },
] as const;

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** A one-page PDF (4 x 6 in) with a few lines of text: a stand-in for a carrier's label. */
export function fakeLabelPdf(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[^\x20-\x7e]/g, "?").replace(/([\\()])/g, "\\$1");
  const text = lines.map((l, i) => `BT /F1 ${i === 0 ? 18 : 11} Tf 24 ${396 - i * 22} Td (${esc(l)}) Tj ET`);
  const content = text.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 288 432] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

type Failure = "refused" | "ambiguous_before" | "ambiguous_after";

export class FakeLabelProvider implements LabelProvider {
  readonly name = "fake";
  /** Labels made, by idempotency key. A retry with the same key returns the same label. */
  readonly bought = new Map<string, BoughtLabel>();
  readonly voided = new Set<string>();
  /** Every call to buy, including retries and failures. */
  buyCalls = 0;
  /** The shipments bought for, in order (tests read the age-check flag here). */
  readonly boughtShipments: LabelShipment[] = [];
  private failures: Failure[] = [];

  /**
   * Make the next call to buy fail: `refused` (nothing bought), `ambiguous_before` (a timeout before the
   * provider acted) or `ambiguous_after` (the label was made but the answer was lost).
   */
  failNextBuy(f: Failure): void {
    this.failures.push(f);
  }

  async quote(shipment: LabelShipment): Promise<LabelRate[]> {
    const grams = shipment.parcels.reduce((s, p) => s + p.weightGrams, 0);
    const kg = Math.max(1, Math.ceil(grams / 1000));
    return SERVICES.map((s) => ({
      rateId: `fake_rate_${s.service}_${kg}`,
      service: s.service,
      carrier: "Fake Post",
      serviceName: `${s.serviceName} (${s.days === 1 ? "next day" : `${s.days} days`})`,
      amountMinor: s.base + s.perKg * (kg - 1),
      currency: "EUR",
      estimatedDays: s.days,
    }));
  }

  async buy(args: {
    service: string;
    shipment: LabelShipment;
    idempotencyKey: string;
  }): Promise<BoughtLabel> {
    this.buyCalls += 1;
    const failure = this.failures.shift();
    if (failure === "refused") throw new LabelProviderError("The fake carrier refused this parcel");
    if (failure === "ambiguous_before") throw new LabelProviderError("Timed out", true);
    const done = this.bought.get(args.idempotencyKey);
    if (done) {
      if (failure === "ambiguous_after") throw new LabelProviderError("Timed out", true);
      return done;
    }
    const rate = (await this.quote(args.shipment)).find((r) => r.service === args.service);
    if (!rate) throw new LabelProviderError(`Unknown service: ${args.service}`);
    this.boughtShipments.push(args.shipment);
    const h = hash(args.idempotencyKey);
    const tracking = `FK${h.slice(0, 10).toUpperCase()}`;
    const label: BoughtLabel = {
      providerLabelId: `fake_lbl_${h.slice(0, 16)}`,
      carrier: rate.carrier,
      service: rate.service,
      trackingNumber: tracking,
      trackingUrl: `https://tracking.example.com/${tracking}`,
      labelUrl: null,
      label: {
        contentType: "application/pdf",
        data: fakeLabelPdf([
          "FAKE LABEL - NOT FOR POSTING",
          `${rate.carrier} ${rate.serviceName}`,
          `Tracking ${tracking}`,
          `Ref ${args.shipment.reference}`,
          ...(args.shipment.ageCheck ? ["ADULT SIGNATURE / CHECK ID ON DELIVERY"] : []),
          `To ${args.shipment.to.name}, ${args.shipment.to.postalCode} ${args.shipment.to.country}`,
        ]),
      },
      costMinor: rate.amountMinor,
      currency: rate.currency,
    };
    this.bought.set(args.idempotencyKey, label);
    if (failure === "ambiguous_after") throw new LabelProviderError("Timed out", true);
    return label;
  }

  async void(providerLabelId: string): Promise<void> {
    const known = [...this.bought.values()].some((l) => l.providerLabelId === providerLabelId);
    if (!known && !providerLabelId.startsWith("fake_lbl_")) {
      throw new LabelProviderError("Unknown label");
    }
    this.voided.add(providerLabelId);
  }
}
