"use client";
// The Variants card: one row per variant with its values, SKU, price in the chosen market, stock, on/off
// and the default star; grouped by an option with group-level price edits; rows selected one by one or
// "all Large", then changed together in the bulk edit sheet; missing combinations made in the generate
// dialog. SKU, price and on/off are edited in the row. Every change is one audited server action.
import {
  ChevronRightIcon,
  ImageIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  SparklesIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react";
import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AdminOption } from "@/lib/catalog/options-admin";
import { cn } from "@/lib/utils";
import {
  bulkEditVariantsAction,
  deleteVariantAction,
  setDefaultVariantAction,
  setVariantSkuAction,
} from "../variant-actions";
import { BulkEditSheet } from "./bulk-edit-sheet";
import { ConfirmDialog } from "./confirm-dialog";
import { type Combination, GenerateDialog } from "./generate-dialog";
import { useRun } from "./use-run";
import {
  decimalFromMinor,
  formatIn,
  groupVariants,
  minorFromDecimal,
  type PriceMarket,
  plural,
  priceRange,
  sortByValues,
  type VariantRow,
  variantsWithValues,
} from "./variant-helpers";

export function VariantsEditor({
  productId,
  variants: unsorted,
  options,
  defaultVariantId,
  markets,
  missing,
  canWrite,
  maxVariants,
  costCurrency,
}: {
  productId: string;
  variants: VariantRow[];
  /** Options with their live values (archived left out). */
  options: AdminOption[];
  defaultVariantId: string | null;
  markets: PriceMarket[];
  missing: Combination[];
  canWrite: boolean;
  maxVariants: number;
  /** The cost currency to start the bulk edit with. */
  costCurrency: string;
}) {
  const { run } = useRun();
  // In option and value order (S before M, Natural before Navy), as on the shop, whatever order they were made in.
  const variants = sortByValues(unsorted, options);
  const [marketKey, setMarketKey] = useState(markets[0]?.country ?? "");
  const market = markets.find((m) => m.country === marketKey) ?? (markets[0] as PriceMarket);
  const [groupBy, setGroupBy] = useState<string>(options.length > 1 ? (options[0]?.id ?? "") : "");
  const groupOption = options.find((o) => o.id === groupBy);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<{ ids: string[]; valueIds: string[]; title: string } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [deleting, setDeleting] = useState<VariantRow | null>(null);

  // Drop selections of variants that are gone after a refresh.
  const ids = variants.map((v) => v.id).join(",");
  useEffect(() => {
    const live = new Set(ids.split(","));
    setSelected((s) => new Set([...s].filter((id) => live.has(id))));
  }, [ids]);

  const valueById = useMemo(
    () => new Map(options.flatMap((o) => o.values.map((v) => [v.id, { ...v, option: o }] as const))),
    [options],
  );
  const imageOf = (v: VariantRow) =>
    v.imageSrc ??
    Object.values(v.values)
      .map((id) => valueById.get(id)?.imageSrc)
      .find(Boolean) ??
    null;
  const groups = groupOption ? groupVariants(variants, groupOption) : null;
  const toggle = (idsToToggle: string[], on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      for (const id of idsToToggle) on ? next.add(id) : next.delete(id);
      return next;
    });
  const allState = (list: string[]) => {
    const n = list.filter((id) => selected.has(id)).length;
    return n === 0 ? "none" : n === list.length ? "all" : "some";
  };
  const selectedIds = variants.filter((v) => selected.has(v.id)).map((v) => v.id);
  const openBulk = (ids: string[], valueIds: string[] = [], title?: string) =>
    setBulk({ ids, valueIds, title: title ?? `Edit ${plural(ids.length, "variant")}` });

  const setActive = (idsToSet: string[], on: boolean) =>
    run(bulkEditVariantsAction, { productId, variantIds: idsToSet, active: on ? "true" : "false" });

  const head = (
    <TableHeader>
      <TableRow>
        {canWrite ? (
          <TableHead className="w-10 pl-4">
            <Checkbox
              aria-label="Select every variant"
              checked={allState(variants.map((v) => v.id)) === "all"}
              indeterminate={allState(variants.map((v) => v.id)) === "some"}
              onCheckedChange={(on) =>
                toggle(
                  variants.map((v) => v.id),
                  on,
                )
              }
            />
          </TableHead>
        ) : null}
        <TableHead>Variant</TableHead>
        <TableHead>SKU</TableHead>
        <TableHead className="text-right">Price</TableHead>
        <TableHead className="text-right">Stock</TableHead>
        <TableHead className="pr-4 text-right">
          <span className="sr-only">On sale, default and more</span>
        </TableHead>
      </TableRow>
    </TableHeader>
  );

  const row = (v: VariantRow, indent: boolean) => (
    <VariantTableRow
      key={v.id}
      v={v}
      productId={productId}
      market={market}
      indent={indent}
      canWrite={canWrite}
      image={imageOf(v)}
      isDefault={v.id === defaultVariantId}
      selected={selected.has(v.id)}
      onSelect={(on) => toggle([v.id], on)}
      onDelete={() => setDeleting(v)}
      onEdit={() => openBulk([v.id], [], `Edit ${v.label || v.sku}`)}
      label={v.label || (options.length === 0 ? (variants.length === 1 ? "Default" : v.sku) : "No values")}
      swatch={
        groupOption
          ? null
          : (Object.values(v.values)
              .map((id) => valueById.get(id))
              .find((x) => x?.option.kind === "swatch" && (x.swatchColor || x.swatchImage)) ?? null)
      }
    />
  );

  return (
    <div className="flex flex-col">
      {missing.length > 0 && canWrite ? (
        <div className="px-4 pb-3">
          <Alert>
            <SparklesIcon />
            <AlertTitle>
              {missing.length === 1
                ? "1 combination doesn't exist yet"
                : `${missing.length}${missing.length >= 1000 ? "+" : ""} combinations don't exist yet`}
            </AlertTitle>
            <AlertDescription>
              {missing
                .slice(0, 8)
                .map((m) => m.label)
                .join(", ")}
              {missing.length > 8 ? ` and ${missing.length - 8} more` : ""}. Customers can't pick these until
              they are made.
            </AlertDescription>
            <div className="col-start-2 pt-2">
              <Button size="sm" onClick={() => setGenerating(true)}>
                Generate variants
              </Button>
            </div>
          </Alert>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-y bg-muted/40 px-4 py-2">
        {canWrite && variants.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1 text-sm">
            <span className="text-muted-foreground">Select</span>
            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                toggle(
                  variants.map((v) => v.id),
                  true,
                )
              }
            >
              All
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setSelected(new Set())}>
              None
            </Button>
            {options.map((o) => (
              <DropdownMenu key={o.id}>
                <DropdownMenuTrigger render={<Button variant="ghost" size="xs" />}>
                  {o.name}
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Select all with {o.name}</DropdownMenuLabel>
                    {o.values.map((val) => {
                      const n = variantsWithValues(variants, [val.id]).length;
                      return (
                        <DropdownMenuItem
                          key={val.id}
                          disabled={n === 0}
                          onClick={() => setSelected(new Set(variantsWithValues(variants, [val.id])))}
                        >
                          All {val.label}
                          <span className="ml-auto pl-4 text-xs text-muted-foreground tabular-nums">{n}</span>
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ))}
          </div>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {options.length > 0 ? (
            <Select
              value={groupBy}
              onValueChange={(v) => setGroupBy(String(v ?? ""))}
              items={[
                { value: "", label: "No grouping" },
                ...options.map((o) => ({ value: o.id, label: `Group by ${o.name}` })),
              ]}
            >
              <SelectTrigger size="sm" aria-label="Group by">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="">No grouping</SelectItem>
                  {options.map((o) => (
                    <SelectItem key={o.id} value={o.id}>
                      Group by {o.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          ) : null}
          {markets.length > 1 ? (
            <Select
              value={marketKey}
              onValueChange={(v) => setMarketKey(String(v))}
              items={markets.map((m) => ({ value: m.country, label: `${m.name} (${m.currency})` }))}
            >
              <SelectTrigger size="sm" aria-label="Prices for market">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {markets.map((m) => (
                    <SelectItem key={m.country} value={m.country}>
                      {m.name} ({m.currency})
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          ) : null}
        </div>
      </div>

      {selectedIds.length > 0 && canWrite ? (
        <section
          className="flex flex-wrap items-center gap-2 border-b bg-accent/50 px-4 py-2 text-sm"
          aria-label="Selected variants"
        >
          <span className="font-medium">{plural(selectedIds.length, "variant")} selected</span>
          <Button size="sm" onClick={() => openBulk(selectedIds)}>
            <PencilIcon data-icon="inline-start" />
            Bulk edit
          </Button>
          <Button size="sm" variant="outline" onClick={() => void setActive(selectedIds, true)}>
            Switch on
          </Button>
          <Button size="sm" variant="outline" onClick={() => void setActive(selectedIds, false)}>
            Switch off
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </section>
      ) : null}

      <Table>
        {head}
        <TableBody>
          {groups
            ? groups.map((g) => {
                const key = g.valueId ?? "other";
                const valueId = g.valueId;
                const open = !collapsed.has(key);
                const ids = g.variants.map((v) => v.id);
                const state = allState(ids);
                const val = g.valueId ? valueById.get(g.valueId) : undefined;
                const amounts = g.variants.flatMap((v) => v.prices[market.country]?.amountMinor ?? []);
                const counted = g.variants.filter((v) => v.stock !== null);
                return (
                  <Fragment key={key}>
                    <TableRow className="bg-muted/30 hover:bg-muted/50">
                      {canWrite ? (
                        <TableCell className="pl-4">
                          <Checkbox
                            aria-label={`Select every ${g.label}`}
                            checked={state === "all"}
                            indeterminate={state === "some"}
                            onCheckedChange={(on) => toggle(ids, on)}
                          />
                        </TableCell>
                      ) : null}
                      <TableCell>
                        <button
                          type="button"
                          className="flex items-center gap-2 text-left font-semibold"
                          aria-expanded={open}
                          onClick={() =>
                            setCollapsed((c) => {
                              const next = new Set(c);
                              open ? next.add(key) : next.delete(key);
                              return next;
                            })
                          }
                        >
                          <ChevronRightIcon
                            className={cn(
                              "size-4 text-muted-foreground transition-transform",
                              open && "rotate-90",
                            )}
                          />
                          {val && (val.swatchColor || val.swatchImage) ? <Swatch value={val} /> : null}
                          {g.label}
                          <span className="font-normal text-muted-foreground">
                            {plural(g.variants.length, "variant")}
                          </span>
                        </button>
                      </TableCell>
                      <TableCell />
                      <TableCell className="text-right">
                        {canWrite && g.valueId ? (
                          <GroupPriceInput
                            key={`${market.country}-${amounts.join(",")}`}
                            productId={productId}
                            valueId={g.valueId}
                            label={g.label}
                            market={market}
                            placeholder={priceRange(amounts, (m) => decimalFromMinor(m, market.currency))}
                          />
                        ) : (
                          <span className="tabular-nums">
                            {priceRange(amounts, (m) => formatIn(market, m))}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {counted.length === 0 ? "" : counted.reduce((n, v) => n + (v.stock ?? 0), 0)}
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        {canWrite && valueId ? (
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => openBulk(ids, [valueId], `Edit all ${g.label}`)}
                          >
                            Edit all
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                    {open ? g.variants.map((v) => row(v, true)) : null}
                  </Fragment>
                );
              })
            : variants.map((v) => row(v, false))}
          {variants.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                No variants yet.
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>

      {canWrite ? (
        <div className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link href={`/admin/catalogue/${productId}/variants/new`} />}
          >
            <PlusIcon data-icon="inline-start" />
            Add variant
          </Button>
          {missing.length > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => setGenerating(true)}>
              <SparklesIcon data-icon="inline-start" />
              Generate variants
            </Button>
          ) : null}
          <span className="ml-auto text-xs text-muted-foreground">
            {plural(variants.length, "variant")}
            {variants.length >= maxVariants * 0.8 ? ` of ${maxVariants}` : ""}. The star marks the one shown
            first.
          </span>
        </div>
      ) : null}

      {canWrite ? (
        <>
          <GenerateDialog
            open={generating}
            onOpenChange={setGenerating}
            productId={productId}
            missing={missing}
            variants={variants}
            defaultVariantId={defaultVariantId}
            market={market}
            room={maxVariants - variants.length}
          />
          {bulk ? (
            <BulkEditSheet
              open
              onOpenChange={(o) => !o && setBulk(null)}
              productId={productId}
              title={bulk.title}
              variants={variants.filter((v) => bulk.ids.includes(v.id))}
              valueIds={bulk.valueIds}
              markets={markets}
              costCurrency={costCurrency}
              onSaved={() => {
                setBulk(null);
                setSelected(new Set());
              }}
            />
          ) : null}
          <ConfirmDialog
            open={deleting !== null}
            onOpenChange={(o) => !o && setDeleting(null)}
            title={`Delete ${deleting?.sku ?? "variant"}?`}
            danger
            confirm="Delete variant"
            description={`${deleting?.label ? `${deleting.label}: its` : "Its"} prices, stock levels and history go with it, and customers can no longer pick it. A variant that has been ordered or stocked can't be deleted: switch it off instead.`}
            onConfirm={() =>
              run(deleteVariantAction, { productId, variantId: deleting?.id ?? "" }, { inline: true })
            }
          />
        </>
      ) : null}
    </div>
  );
}

function Swatch({ value }: { value: { swatchColor: string | null; swatchImage: string | null } }) {
  return value.swatchImage ? (
    // biome-ignore lint/performance/noImgElement: a tiny swatch from an arbitrary product photo URL.
    <img src={value.swatchImage} alt="" className="size-4 rounded-full border object-cover" />
  ) : (
    <span
      aria-hidden
      className="size-4 shrink-0 rounded-full border"
      style={{ backgroundColor: value.swatchColor ?? undefined }}
    />
  );
}

/** "Set price for all Navy": one price, applied to every variant with the value, in this market. */
function GroupPriceInput({
  productId,
  valueId,
  label,
  market,
  placeholder,
}: {
  productId: string;
  valueId: string;
  label: string;
  market: PriceMarket;
  placeholder: string;
}) {
  const { run, pending } = useRun();
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const save = () => {
    if (text.trim() === "") return;
    const minor = minorFromDecimal(text, market.currency);
    if (!minor) return setBad(true);
    setBad(false);
    void run(bulkEditVariantsAction, { productId, valueIds: [valueId], [market.country]: minor }).then(
      (r) => r.ok && setText(""),
    );
  };
  return (
    <Input
      value={text}
      disabled={pending}
      inputMode="decimal"
      placeholder={placeholder || "Set price"}
      aria-label={`Set the ${market.name} price for every ${label}`}
      title={`Type a price and press Enter to set it for every ${label} in ${market.name}`}
      aria-invalid={bad || undefined}
      className="ml-auto h-7 w-20 text-right tabular-nums"
      onChange={(e) => {
        setText(e.target.value);
        setBad(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          save();
        } else if (e.key === "Escape") setText("");
      }}
      onBlur={save}
    />
  );
}

function VariantTableRow({
  v,
  productId,
  market,
  indent,
  canWrite,
  image,
  isDefault,
  selected,
  onSelect,
  onDelete,
  onEdit,
  label,
  swatch,
}: {
  v: VariantRow;
  productId: string;
  market: PriceMarket;
  indent: boolean;
  canWrite: boolean;
  image: string | null;
  isDefault: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onDelete: () => void;
  onEdit: () => void;
  label: string;
  swatch: { swatchColor: string | null; swatchImage: string | null } | null;
}) {
  const { run, pending } = useRun();
  const price = v.prices[market.country];
  const href = `/admin/catalogue/${productId}/variants/${v.id}`;
  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      className={cn(!v.active && "text-muted-foreground")}
    >
      {canWrite ? (
        <TableCell className="pl-4">
          <Checkbox
            aria-label={`Select ${label}`}
            checked={selected}
            onCheckedChange={(on) => onSelect(on)}
          />
        </TableCell>
      ) : null}
      <TableCell>
        <div className={cn("flex items-center gap-2.5", indent && "pl-6")}>
          {image ? (
            // biome-ignore lint/performance/noImgElement: small admin thumbnail of an arbitrary photo URL.
            <img
              src={image}
              alt=""
              className="size-8 shrink-0 rounded-md border object-cover"
              loading="lazy"
            />
          ) : (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted">
              <ImageIcon className="size-4 text-muted-foreground" aria-hidden />
            </span>
          )}
          {swatch ? <Swatch value={swatch} /> : null}
          <Link href={href} className="font-medium hover:underline">
            {label}
          </Link>
          {isDefault ? <span className="sr-only">(default)</span> : null}
          {!v.active ? <Badge variant="neutral">Off</Badge> : null}
        </div>
      </TableCell>
      <TableCell>
        {canWrite ? (
          <SkuInput key={v.sku} productId={productId} variantId={v.id} sku={v.sku} />
        ) : (
          <span className="font-mono text-xs">{v.sku}</span>
        )}
      </TableCell>
      <TableCell className="text-right">
        {canWrite ? (
          <PriceInput
            key={`${market.country}-${price?.amountMinor ?? ""}`}
            productId={productId}
            variantId={v.id}
            market={market}
            amountMinor={price?.amountMinor ?? null}
            label={label}
          />
        ) : (
          <span className="tabular-nums">{price ? formatIn(market, price.amountMinor) : "Not sold"}</span>
        )}
        {price?.saleAmountMinor != null ? (
          <div className="text-xs text-muted-foreground tabular-nums">
            Sale {formatIn(market, price.saleAmountMinor)}
            {price.saleOn ? " (on)" : ""}
          </div>
        ) : null}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {v.stock === null ? (
          <span className="text-xs text-muted-foreground">Not tracked</span>
        ) : (
          <span className={cn(v.stock <= 0 && "text-destructive")}>{v.stock}</span>
        )}
      </TableCell>
      <TableCell className="pr-4">
        <div className="flex items-center justify-end gap-0.5">
          <span className="mr-1.5 inline-flex" title={v.active ? "On sale" : "Off: not shown in the shop"}>
            <Switch
              size="sm"
              checked={v.active}
              disabled={!canWrite || pending}
              aria-label={`${label} on sale`}
              onCheckedChange={(on) =>
                void run(bulkEditVariantsAction, {
                  productId,
                  variantIds: v.id,
                  active: on ? "true" : "false",
                })
              }
            />
          </span>
          {canWrite ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={pending}
                    aria-pressed={isDefault}
                    aria-label={isDefault ? `${label} is the default: clear` : `Set ${label} as default`}
                    onClick={() =>
                      void run(setDefaultVariantAction, { productId, variantId: isDefault ? "" : v.id })
                    }
                  />
                }
              >
                <StarIcon
                  className={cn(isDefault ? "fill-current text-foreground" : "text-muted-foreground")}
                />
              </TooltipTrigger>
              <TooltipContent>{isDefault ? "Shown first. Click to clear." : "Set as default"}</TooltipContent>
            </Tooltip>
          ) : isDefault ? (
            <StarIcon className="size-4 fill-current" aria-label="Default" />
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label={`More for ${label}`} />}
            >
              <MoreHorizontalIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuItem render={<Link href={href} />}>
                  <PencilIcon />
                  Edit variant
                </DropdownMenuItem>
                {canWrite ? (
                  <>
                    <DropdownMenuItem onClick={onEdit}>Quick edit prices, cost, weight</DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() =>
                        void run(setDefaultVariantAction, { productId, variantId: isDefault ? "" : v.id })
                      }
                    >
                      <StarIcon />
                      {isDefault ? "Clear default" : "Set as default"}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuGroup>
              {canWrite ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuItem variant="destructive" onClick={onDelete}>
                      <Trash2Icon />
                      Delete variant
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
}

function SkuInput({ productId, variantId, sku }: { productId: string; variantId: string; sku: string }) {
  const { run, pending } = useRun();
  const [text, setText] = useState(sku);
  const save = () => {
    const next = text.trim().toUpperCase();
    if (next === sku) return setText(sku);
    void run(setVariantSkuAction, { productId, variantId, sku: next }).then((r) => {
      if (!r.ok) setText(sku);
    });
  };
  return (
    <Input
      value={text}
      disabled={pending}
      maxLength={64}
      aria-label="SKU"
      className="h-7 min-w-32 border-transparent bg-transparent px-1.5 font-mono text-xs shadow-none hover:border-input focus-visible:border-ring"
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") setText(sku);
      }}
    />
  );
}

function PriceInput({
  productId,
  variantId,
  market,
  amountMinor,
  label,
}: {
  productId: string;
  variantId: string;
  market: PriceMarket;
  amountMinor: number | null;
  label: string;
}) {
  const { run, pending } = useRun();
  const start = decimalFromMinor(amountMinor, market.currency);
  const [text, setText] = useState(start);
  const [bad, setBad] = useState(false);
  const save = () => {
    if (text.trim() === start) return;
    const minor = minorFromDecimal(text, market.currency);
    // Clearing a price (not sold here) is done on the variant's page, where it is clear what it means.
    if (minor === "") return setText(start);
    if (minor === null) return setBad(true);
    setBad(false);
    void run(bulkEditVariantsAction, { productId, variantIds: variantId, [market.country]: minor }).then(
      (r) => {
        if (!r.ok) setText(start);
      },
    );
  };
  return (
    <Input
      value={text}
      disabled={pending}
      inputMode="decimal"
      placeholder="Not sold"
      aria-label={`${label} price in ${market.name}`}
      aria-invalid={bad || undefined}
      className="ml-auto h-7 w-20 border-transparent bg-transparent px-1.5 text-right tabular-nums shadow-none hover:border-input focus-visible:border-ring aria-invalid:border-destructive"
      onChange={(e) => {
        setText(e.target.value);
        setBad(false);
      }}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          setText(start);
          setBad(false);
        }
      }}
    />
  );
}
