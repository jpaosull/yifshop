"use client";
// One picker per option of a product: round swatches, pill buttons or a dropdown, as staff chose for the
// option. Swatches and pills are a radio group each (arrow keys move between values, as the subscribe
// choice does); the dropdown is the browser's own <select>, for options with many values.
//
// Every value can be picked. One that isn't made with the other values chosen ("unavailable": no small
// navy) is drawn faded and struck through; picking it moves the other options to a combination that
// exists (pickValue), and the live region says what moved. One that is made but sold out is drawn with a
// dashed edge and stays selectable, so the customer can ask to be told when it is back.
import { useId } from "react";
import { FieldLabel } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { DEFAULT_OPTION_NAME } from "@/lib/catalog/variant-label";
import {
  type ShopOption,
  type ShopOptionValue,
  type ValueState,
  valueState,
} from "@/lib/catalog/variant-select";
import { cn } from "@/lib/utils";
import { useVariant } from "./VariantContext";

// A diagonal line corner to corner, in the text colour: "this combination isn't made".
const STRIKE =
  "pointer-events-none absolute inset-0 rounded-[inherit] bg-[linear-gradient(to_top_right,transparent_calc(50%-0.75px),currentColor_calc(50%-0.75px),currentColor_calc(50%+0.75px),transparent_calc(50%+0.75px))]";

const selectClass =
  "h-12 w-full rounded-lg border border-input bg-background px-3 text-base outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

/** What a screen reader (and the tooltip) adds after a value's name. */
function stateNote(state: ValueState): string {
  return state === "sold_out"
    ? "sold out"
    : state === "unavailable"
      ? "not available with your other choices"
      : "";
}

export function VariantPicker() {
  const ctx = useVariant();
  if (!ctx || ctx.product.options.length === 0) return null;
  return (
    <div className="flex flex-col gap-5">
      {ctx.product.options.map((o) => (
        <OptionPicker key={o.id} option={o} />
      ))}
    </div>
  );
}

function OptionPicker({ option }: { option: ShopOption }) {
  const ctx = useVariant();
  const id = useId();
  if (!ctx) return null;
  const { product, selection, pick } = ctx;
  const chosenId = selection[option.id] ?? "";
  const chosen = option.values.find((v) => v.id === chosenId);
  const states = new Map(option.values.map((v) => [v.id, valueState(product, selection, option.id, v.id)]));
  const name = option.name === DEFAULT_OPTION_NAME ? "Choose one" : option.name;
  const labelId = `${id}-label`;

  if (option.kind === "dropdown") {
    return (
      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-select`} className="text-base font-semibold">
          {name}
        </label>
        <select
          id={`${id}-select`}
          value={chosenId}
          onChange={(e) => pick(option.id, e.target.value)}
          className={selectClass}
        >
          {option.values.map((v) => {
            const note = stateNote(states.get(v.id) ?? "available");
            return (
              <option key={v.id} value={v.id}>
                {v.label}
                {note ? ` (${note})` : ""}
              </option>
            );
          })}
        </select>
      </div>
    );
  }

  const swatch = option.kind === "swatch";
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-base">
        <span id={labelId} className="font-semibold">
          {name}
        </span>
        {swatch && chosen ? (
          // The chosen colour's name: swatches alone don't say it. Hidden from screen readers, which hear
          // the checked radio instead.
          <span aria-hidden="true" className="text-muted-foreground">
            : {chosen.label}
          </span>
        ) : null}
      </p>
      <RadioGroup
        aria-labelledby={labelId}
        value={chosenId}
        onValueChange={(v) => pick(option.id, String(v))}
        className={cn("flex w-full flex-wrap", swatch ? "gap-2.5" : "gap-2")}
      >
        {option.values.map((v) =>
          swatch ? (
            <SwatchItem
              key={v.id}
              id={`${id}-${v.id}`}
              value={v}
              state={states.get(v.id) ?? "available"}
              checked={v.id === chosenId}
            />
          ) : (
            <PillItem key={v.id} id={`${id}-${v.id}`} value={v} state={states.get(v.id) ?? "available"} />
          ),
        )}
      </RadioGroup>
    </div>
  );
}

function PillItem({ id, value, state }: { id: string; value: ShopOptionValue; state: ValueState }) {
  const note = stateNote(state);
  return (
    <FieldLabel
      htmlFor={id}
      className={cn(
        "relative min-h-11 w-auto min-w-14 cursor-pointer items-center justify-center gap-0 overflow-hidden rounded-full border px-4 text-[15px] font-semibold transition-colors has-focus-visible:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
        "border-input hover:border-primary has-data-checked:border-primary has-data-checked:bg-primary has-data-checked:text-primary-foreground",
        state === "sold_out" && "border-dashed text-muted-foreground",
        state === "unavailable" && "border-border text-muted-foreground/70",
      )}
    >
      <RadioGroupItem id={id} value={value.id} className="absolute sr-only" />
      {value.label}
      {note ? <span className="sr-only"> ({note})</span> : null}
      {state === "unavailable" ? <span aria-hidden="true" className={STRIKE} /> : null}
    </FieldLabel>
  );
}

function SwatchItem({
  id,
  value,
  state,
  checked,
}: {
  id: string;
  value: ShopOptionValue;
  state: ValueState;
  checked: boolean;
}) {
  const note = stateNote(state);
  const fill = value.swatch;
  return (
    <FieldLabel
      htmlFor={id}
      className={cn(
        "group/swatch relative size-11 w-11 shrink-0 cursor-pointer gap-0 rounded-full border-2 border-transparent transition-colors hover:border-input has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
        state === "sold_out" && "border-dashed border-muted-foreground/60",
        checked &&
          "border-solid border-primary hover:border-primary has-data-checked:border-primary has-data-checked:bg-transparent",
      )}
    >
      <RadioGroupItem id={id} value={value.id} className="absolute sr-only" />
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-0.5 block overflow-hidden rounded-full border border-foreground/15 bg-muted bg-cover bg-center",
          state === "sold_out" && "opacity-60",
          state === "unavailable" && "text-foreground opacity-40",
        )}
        style={{
          backgroundColor: fill?.color ?? undefined,
          backgroundImage: fill?.image ? `url(${JSON.stringify(fill.image)})` : undefined,
        }}
      >
        {fill ? null : (
          <span className="grid size-full place-items-center text-xs font-semibold text-foreground">
            {value.label.charAt(0)}
          </span>
        )}
        {state === "unavailable" ? (
          <span className="absolute top-1/2 left-1/2 h-0.5 w-[150%] -translate-x-1/2 -translate-y-1/2 -rotate-45 bg-background shadow-[0_0_0_0.5px] shadow-foreground/40" />
        ) : null}
      </span>
      <span className="sr-only">
        {value.label}
        {note ? ` (${note})` : ""}
      </span>
      {/* The name on hover and keyboard focus (CSS only: a popup tooltip would stay open while the
          arrow keys move focus between radios). Screen readers hear the sr-only text above. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 -translate-x-1/2 rounded-md bg-foreground px-2.5 py-1 text-xs font-medium whitespace-nowrap text-background opacity-0 transition-opacity group-hover/swatch:opacity-100 group-has-focus-visible/swatch:opacity-100"
      >
        {value.label}
        {note ? ` (${note})` : ""}
      </span>
    </FieldLabel>
  );
}
