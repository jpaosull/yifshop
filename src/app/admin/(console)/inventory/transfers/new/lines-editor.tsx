"use client";
// The lines of a new transfer: pick a variant and a quantity per row, add or remove rows. Posts the rows as
// the JSON the createTransfer spec expects, in one hidden input.
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { inputCls } from "../../../_components/ui";

type Row = { key: number; variantId: string; quantity: string };
export type VariantOption = { id: string; label: string };

export function LinesEditor({ options }: { options: VariantOption[] }) {
  const [rows, setRows] = useState<Row[]>([{ key: 0, variantId: "", quantity: "1" }]);
  const [next, setNext] = useState(1);
  const json = JSON.stringify(
    rows
      .filter((r) => r.variantId && /^\d+$/.test(r.quantity))
      .map((r) => ({ variantId: r.variantId, quantity: Number(r.quantity) })),
  );
  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <div className="flex flex-col gap-3">
      <input type="hidden" name="lines" value={json} />
      {rows.map((r, i) => (
        <div key={r.key} className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
          <Field>
            <FieldLabel htmlFor={`line-v-${r.key}`}>
              {i === 0 ? "Variant" : <span className="sr-only">Variant</span>}
            </FieldLabel>
            <select
              id={`line-v-${r.key}`}
              className={inputCls}
              value={r.variantId}
              onChange={(e) => update(r.key, { variantId: e.target.value })}
            >
              <option value="">Choose a variant</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
          <Field>
            <FieldLabel htmlFor={`line-q-${r.key}`}>
              {i === 0 ? "Units" : <span className="sr-only">Units</span>}
            </FieldLabel>
            <Input
              id={`line-q-${r.key}`}
              inputMode="numeric"
              value={r.quantity}
              onChange={(e) => update(r.key, { quantity: e.target.value })}
              className="tabular-nums"
            />
          </Field>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={rows.length === 1}
            onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
          >
            <XIcon />
            <span className="sr-only">Remove line</span>
          </Button>
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setRows((rs) => [...rs, { key: next, variantId: "", quantity: "1" }]);
            setNext(next + 1);
          }}
        >
          <PlusIcon data-icon="inline-start" />
          Add line
        </Button>
      </div>
    </div>
  );
}
