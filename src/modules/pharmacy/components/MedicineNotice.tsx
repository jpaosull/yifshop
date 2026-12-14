// What the product page says about a medicine: its legal category, active ingredients and strengths, pack,
// the patient leaflet, the shop's warnings, or why it can't be bought in this market. Pure presentation:
// the cart, checkout and payment check everything again on the server (src/modules/pharmacy).
import { FileTextIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { Market } from "@/lib/markets";
import { formatStrength, MEDICINE_DESCRIPTIONS, MEDICINE_LABELS } from "@/modules/pharmacy/categories";
import type { MedicineDetails } from "@/modules/pharmacy/data";
import { medicineSaleCheck } from "@/modules/pharmacy/rules";

const NOTE = "rounded-2xl border-0 bg-muted p-5 text-foreground";

/** True when the product is a medicine this market doesn't sell. */
export function medicineNotSoldHere(market: Market, p: { medicine: MedicineDetails["category"] | null }) {
  return !medicineSaleCheck(market, p);
}

export function MedicineNotice({ market, medicine }: { market: Market; medicine: MedicineDetails }) {
  if (!medicineSaleCheck(market, { medicine: medicine.category })) {
    return (
      <Alert role="note" className={NOTE}>
        <AlertTitle className="text-lg font-semibold">Not available in this country</AlertTitle>
        <AlertDescription className="text-[15px]">
          We don&apos;t sell this medicine here, so it can&apos;t be ordered.
        </AlertDescription>
      </Alert>
    );
  }
  const warnings = medicine.warnings
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    <Alert role="note" className={NOTE}>
      <AlertTitle className="text-lg font-semibold">{MEDICINE_LABELS[medicine.category]}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2 text-[15px]">
        <p>{MEDICINE_DESCRIPTIONS[medicine.category]}</p>
        {medicine.ingredients.length > 0 ? (
          <p>
            <span className="font-semibold">Active ingredients: </span>
            {medicine.ingredients.map((i) => `${i.name} ${formatStrength(i.strength, i.unit)}`).join(", ")}
            {` (per unit). ${medicine.unitsPerPack} ${medicine.doseForm} a pack.`}
          </p>
        ) : null}
        {medicine.questions.length > 0 ? (
          <p>At checkout we ask a few questions to check it is suitable for you.</p>
        ) : null}
        {warnings.map((w) => (
          <p key={w} className="font-semibold whitespace-pre-line">
            {w}
          </p>
        ))}
        <p>Always read the label and the patient information leaflet.</p>
        {medicine.leafletUrl ? (
          <a
            href={medicine.leafletUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 font-semibold underline underline-offset-4"
          >
            <FileTextIcon data-icon="inline-start" className="size-4" />
            Patient information leaflet
          </a>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
