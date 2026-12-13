"use client";
// Generate variants: tick the combinations to make, pick the variant whose prices, cost and weight they
// copy, check the suggested SKUs (made unique against the shop), optionally create them switched off. One
// action makes them all and says what was created and what was skipped.
import { useId, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { generateVariantsAction } from "../variant-actions";
import { useRun } from "./use-run";
import { formatIn, type PriceMarket, plural, type VariantRow } from "./variant-helpers";

/** A combination with no variant yet: its value ids in option order, "S / Navy" and a suggested SKU. */
export type Combination = { key: string; valueIds: string[]; label: string; sku: string };

const SKU = /^[A-Z0-9][A-Z0-9._-]{1,63}$/;

export function GenerateDialog({
  open,
  onOpenChange,
  productId,
  missing,
  variants,
  defaultVariantId,
  market,
  room,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  productId: string;
  missing: Combination[];
  variants: VariantRow[];
  defaultVariantId: string | null;
  market: PriceMarket;
  /** How many more variants the product may have. */
  room: number;
}) {
  const id = useId();
  const { run, pending } = useRun();
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [skus, setSkus] = useState<Record<string, string>>({});
  const [template, setTemplate] = useState("");
  const [inactive, setInactive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A fresh start each time it opens: everything ticked, the suggested SKUs, the default as template.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTicked(new Set(missing.map((m) => m.key)));
      setSkus({});
      setTemplate(defaultVariantId ?? variants[0]?.id ?? "");
      setInactive(false);
      setError(null);
    }
  }

  const skuOf = (c: Combination) => skus[c.key] ?? c.sku;
  const chosen = missing.filter((c) => ticked.has(c.key));
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const c of chosen) {
    const s = skuOf(c).trim().toUpperCase();
    if (!SKU.test(s)) problems.push(`${c.label}: SKU must be 2 to 64 letters, numbers, . _ -`);
    else if (seen.has(s)) problems.push(`${c.label} and ${seen.get(s)} have the same SKU`);
    else if (variants.some((v) => v.sku === s)) problems.push(`${c.label}: ${s} is already used`);
    seen.set(s, c.label);
  }
  if (chosen.length > room)
    problems.push(`Only ${room} more variant${room === 1 ? "" : "s"} fit on this product`);
  const tpl = variants.find((v) => v.id === template);
  const tplPrice = tpl?.prices[market.country];

  const submit = async () => {
    setError(null);
    const r = await run(
      generateVariantsAction,
      {
        productId,
        combinations: JSON.stringify(chosen.map((c) => c.valueIds)),
        templateVariantId: template,
        skus: JSON.stringify(Object.fromEntries(chosen.map((c) => [c.key, skuOf(c).trim().toUpperCase()]))),
        inactive: inactive ? "true" : "false",
      },
      { inline: true },
    );
    if (r.ok) onOpenChange(false);
    else setError(r.message);
  };

  const allState = chosen.length === 0 ? "none" : chosen.length === missing.length ? "all" : "some";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Generate variants</DialogTitle>
          <DialogDescription>
            Make variants for the combinations that don't exist yet. They copy the template's prices in every
            market (with any sale), its cost and weight; stock starts at 0 when the template's is counted.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-tpl`}>Copy prices, cost and weight from</FieldLabel>
              {variants.length > 0 ? (
                <Select
                  value={template}
                  onValueChange={(v) => setTemplate(String(v ?? ""))}
                  items={variants.map((v) => ({ value: v.id, label: `${v.label || v.sku} (${v.sku})` }))}
                >
                  <SelectTrigger id={`${id}-tpl`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {variants.map((v) => (
                        <SelectItem key={v.id} value={v.id}>
                          {v.label || v.sku} ({v.sku})
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              ) : (
                <p className="text-sm text-muted-foreground">No variant to copy: set prices afterwards.</p>
              )}
              {tpl ? (
                <FieldDescription>
                  {tplPrice
                    ? `${formatIn(market, tplPrice.amountMinor)} in ${market.name}`
                    : `Not sold in ${market.name}`}
                  {tpl.costMinor !== null && tpl.costCurrency
                    ? `, cost ${formatIn({ currency: tpl.costCurrency, locale: market.locale }, tpl.costMinor)}`
                    : ""}
                  {tpl.weightGrams ? `, ${tpl.weightGrams} g` : ""}
                </FieldDescription>
              ) : null}
            </Field>
            <Field orientation="horizontal" className="self-end pb-1">
              <Checkbox id={`${id}-off`} checked={inactive} onCheckedChange={setInactive} />
              <FieldLabel htmlFor={`${id}-off`} className="font-normal">
                Create them switched off, to check before they're sold
              </FieldLabel>
            </Field>
          </div>

          <div className="rounded-lg border">
            <div className="flex items-center gap-3 border-b bg-muted/40 px-3 py-2 text-sm">
              <Checkbox
                aria-label="Tick every combination"
                checked={allState === "all"}
                indeterminate={allState === "some"}
                onCheckedChange={(on) => setTicked(new Set(on ? missing.map((m) => m.key) : []))}
              />
              <span className="flex-1 font-medium">Combination</span>
              <span className="w-56 font-medium">SKU</span>
            </div>
            <ul className="flex max-h-80 flex-col divide-y overflow-y-auto">
              {missing.map((c) => (
                <li key={c.key} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                  <Checkbox
                    id={`${id}-${c.key}`}
                    checked={ticked.has(c.key)}
                    onCheckedChange={(on) =>
                      setTicked((t) => {
                        const next = new Set(t);
                        on ? next.add(c.key) : next.delete(c.key);
                        return next;
                      })
                    }
                  />
                  <Label htmlFor={`${id}-${c.key}`} className="flex-1 font-normal">
                    {c.label}
                  </Label>
                  <Input
                    value={skuOf(c)}
                    disabled={!ticked.has(c.key)}
                    maxLength={64}
                    aria-label={`SKU for ${c.label}`}
                    className="h-7 w-56 font-mono text-xs uppercase"
                    onChange={(e) => setSkus((s) => ({ ...s, [c.key]: e.target.value }))}
                  />
                </li>
              ))}
            </ul>
          </div>

          {problems.length > 0 ? (
            <Alert variant="destructive">
              <AlertDescription>
                <ul className="flex flex-col gap-0.5">
                  {problems.slice(0, 6).map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={pending || chosen.length === 0 || problems.length > 0}
            onClick={() => void submit()}
          >
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {chosen.length === 0 ? "Tick a combination" : `Create ${plural(chosen.length, "variant")}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
