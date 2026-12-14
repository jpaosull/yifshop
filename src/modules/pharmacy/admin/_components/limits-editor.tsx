"use client";
// Quantity limits for a medicine or an ingredient: per order, or per customer over a number of days, in
// packs (and, for an ingredient, milligrams). Posts them as one JSON field; the server validates it
// (src/modules/pharmacy/admin.ts medicineLimitsSchema).
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { MedicineLimit } from "@/modules/pharmacy/tables";
import { Choice } from "./choice";

type Row = { per: "order" | "days"; days: string; maxPacks: string; maxMg: string };

const toRow = (l: MedicineLimit): Row => ({
  per: l.days === null ? "order" : "days",
  days: l.days === null ? "30" : String(l.days),
  maxPacks: l.maxPacks === null ? "" : String(l.maxPacks),
  maxMg: l.maxMg === null ? "" : String(l.maxMg),
});

const num = (s: string) => (s.trim() === "" ? null : Number(s));

export function LimitsEditor({
  name,
  idPrefix,
  initial,
  allowMg,
}: {
  name: string;
  idPrefix: string;
  initial: MedicineLimit[];
  /** Ingredients can limit milligrams; products count packs only. */
  allowMg: boolean;
}) {
  const [rows, setRows] = useState<Row[]>(initial.map(toRow));
  const value: MedicineLimit[] = rows.map((r) => ({
    days: r.per === "order" ? null : num(r.days),
    maxPacks: num(r.maxPacks),
    maxMg: allowMg ? num(r.maxMg) : null,
  }));
  const set = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Field>
      <FieldLabel>Quantity limits</FieldLabel>
      <input type="hidden" name={name} value={JSON.stringify(value)} />
      <div className="flex flex-col gap-2">
        {rows.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own.
          <div key={i} className="flex flex-wrap items-center gap-2">
            <span className="text-sm">At most</span>
            <Input
              aria-label="Packs"
              inputMode="numeric"
              value={r.maxPacks}
              onChange={(e) => set(i, { maxPacks: e.target.value })}
              className="w-20"
              placeholder="packs"
            />
            <span className="text-sm">packs</span>
            {allowMg ? (
              <>
                <span className="text-sm">or</span>
                <Input
                  aria-label="Milligrams"
                  inputMode="decimal"
                  value={r.maxMg}
                  onChange={(e) => set(i, { maxMg: e.target.value })}
                  className="w-28"
                  placeholder="mg"
                />
                <span className="text-sm">mg</span>
              </>
            ) : null}
            <Choice
              label="Per"
              value={r.per}
              onChange={(v) => set(i, { per: v as Row["per"] })}
              options={[
                { value: "order", label: "per order" },
                { value: "days", label: "per customer every" },
              ]}
              className="w-48"
            />
            {r.per === "days" ? (
              <>
                <Input
                  id={`${idPrefix}-days-${i}`}
                  aria-label="Days"
                  inputMode="numeric"
                  value={r.days}
                  onChange={(e) => set(i, { days: e.target.value })}
                  className="w-20"
                />
                <span className="text-sm">days</span>
              </>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
            >
              <Trash2Icon />
              <span className="sr-only">Remove limit</span>
            </Button>
          </div>
        ))}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRows((rs) => [...rs, { per: "order", days: "30", maxPacks: "2", maxMg: "" }])}
          >
            <PlusIcon data-icon="inline-start" />
            Add a limit
          </Button>
        </div>
      </div>
      <FieldDescription>
        {allowMg
          ? "Across every product containing this ingredient. A customer is matched by account, email and delivery address."
          : "For this product. A customer is matched by account, email and delivery address."}
      </FieldDescription>
    </Field>
  );
}
