"use client";
// A medicine's active ingredients: one row each, picked from the shop's list, with the strength per unit
// dose. Posts them as one JSON field; the server validates it (src/modules/pharmacy/admin.ts).
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  type MedicineStrengthUnit,
  STRENGTH_UNIT_LABELS,
  STRENGTH_UNITS,
} from "@/modules/pharmacy/categories";
import { Choice } from "./choice";

type Row = { ingredientId: string; strength: string; unit: MedicineStrengthUnit };

export function IngredientsEditor({
  name,
  initial,
  choices,
}: {
  name: string;
  initial: { ingredientId: string; strength: number; unit: MedicineStrengthUnit }[];
  /** The shop's ingredient list. */
  choices: { id: string; name: string }[];
}) {
  const [rows, setRows] = useState<Row[]>(initial.map((i) => ({ ...i, strength: String(i.strength) })));
  const value = rows
    .filter((r) => r.ingredientId)
    .map((r) => ({ ingredientId: r.ingredientId, strength: Number(r.strength), unit: r.unit }));
  const set = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Field>
      <FieldLabel>Active ingredients</FieldLabel>
      <input type="hidden" name={name} value={JSON.stringify(value)} />
      <div className="flex flex-col gap-2">
        {rows.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity until an ingredient is picked.
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Choice
              label="Ingredient"
              value={r.ingredientId}
              onChange={(v) => set(i, { ingredientId: v })}
              options={choices.map((c) => ({ value: c.id, label: c.name }))}
              className="w-48"
            />
            <Input
              aria-label="Strength per unit"
              inputMode="decimal"
              value={r.strength}
              onChange={(e) => set(i, { strength: e.target.value })}
              className="w-24"
            />
            <Choice
              label="Unit"
              value={r.unit}
              onChange={(v) => set(i, { unit: v as MedicineStrengthUnit })}
              options={STRENGTH_UNITS.map((u) => ({ value: u, label: STRENGTH_UNIT_LABELS[u] }))}
              className="w-32"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
            >
              <Trash2Icon />
              <span className="sr-only">Remove ingredient</span>
            </Button>
          </div>
        ))}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={choices.length === 0}
            onClick={() =>
              setRows((rs) => [...rs, { ingredientId: choices[0]?.id ?? "", strength: "", unit: "mg" }])
            }
          >
            <PlusIcon data-icon="inline-start" />
            Add an ingredient
          </Button>
        </div>
      </div>
      <FieldDescription>
        {choices.length === 0
          ? "Add ingredients under Pharmacy > Ingredients first."
          : "Strength per unit dose (one tablet, one ml). Two products with the same ingredient can't share an order."}
      </FieldDescription>
    </Field>
  );
}
