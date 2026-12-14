"use client";
// The spreadsheet: one row per tracked variant, an on-hand and a held-back cell per location, plus the
// reorder levels.
// Edits live in client state (keyed by cell, each remembering the figure it started from), so they survive
// searching, paging and switching columns. Save sends them as one batch (see saveBulkStock).
import { SearchIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { BulkGridRow } from "@/lib/inventory/bulk";
import { cn } from "@/lib/utils";
import { saveBulkStock } from "./actions";

const MAX = 1_000_000;

type Edit = {
  kind: "cell" | "held" | "point" | "qty";
  variantId: string;
  locationId?: string;
  text: string;
  /** The figure the editor started from (null: empty reorder field). */
  from: number | null;
  committed: number;
  label: string;
};

const keyOf = (kind: Edit["kind"], variantId: string, locationId?: string) =>
  kind === "cell"
    ? `${variantId}|${locationId}`
    : kind === "held"
      ? `${variantId}|${locationId}|held`
      : `${variantId}|${kind}`;

/** The number a cell's text means, or null for empty; undefined when it isn't a whole number. */
function parse(text: string): number | null | undefined {
  const t = text.trim();
  if (t === "") return null;
  if (!/^\d{1,9}$/.test(t)) return undefined;
  const n = Number(t);
  return n <= MAX ? n : undefined;
}

/** What is wrong with an edit, if anything. */
function problem(e: Edit): string | null {
  const n = parse(e.text);
  if (e.kind === "cell") {
    if (n === null || n === undefined) return "Whole number";
    if (n < e.committed) return `Min ${e.committed} (committed)`;
    return null;
  }
  if (e.kind === "held") return n === null || n === undefined ? "Whole number" : null;
  if (n === undefined) return "Whole number";
  if (e.kind === "qty" && n === 0) return "At least 1";
  return null;
}

type Location = { id: string; name: string };

export function BulkEditor({
  rows,
  locations,
  visibleIds,
  allVisible,
  q,
  pager,
}: {
  rows: BulkGridRow[];
  locations: Location[];
  visibleIds: string[];
  allVisible: boolean;
  q: string;
  pager: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [note, setNote] = useState("");
  const [search, setSearch] = useState(q);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const gridRef = useRef<HTMLDivElement>(null);
  const columns = locations.filter((l) => visibleIds.includes(l.id));
  const locationName = useMemo(() => new Map(locations.map((l) => [l.id, l.name])), [locations]);

  const entries = Object.values(edits);
  const invalid = entries.some((e) => problem(e) !== null);
  const count = entries.length;
  const dirty = count > 0;

  // Leaving with unsaved edits: closing the tab or reloading, and following links out of this page.
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (ev: BeforeUnloadEvent) => {
      ev.preventDefault();
    };
    const onClick = (ev: MouseEvent) => {
      const a = (ev.target as Element | null)?.closest?.("a[href]");
      if (!a) return;
      const url = new URL((a as HTMLAnchorElement).href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === pathname) return;
      if (!window.confirm("You have unsaved stock changes. Leave without saving?")) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty, pathname]);

  const setCell = (
    kind: Edit["kind"],
    row: BulkGridRow,
    locationId: string | undefined,
    text: string,
    from: number | null,
    committed: number,
  ) => {
    const key = keyOf(kind, row.variantId, locationId);
    const where = locationName.get(locationId ?? "") ?? "";
    const label =
      kind === "cell"
        ? `${row.sku} at ${where}`
        : kind === "held"
          ? `${row.sku} held back at ${where}`
          : `${row.sku} reorder`;
    setEdits((prev) => {
      const next = { ...prev };
      if (text.trim() === (from === null ? "" : String(from))) delete next[key];
      else next[key] = { kind, variantId: row.variantId, locationId, text, from, committed, label };
      return next;
    });
  };

  const urlFor = (over: { q?: string; locations?: string[] | null }) => {
    const p = new URLSearchParams();
    const query = over.q ?? q;
    if (query) p.set("q", query);
    const locs = over.locations === undefined ? (allVisible ? [] : visibleIds) : (over.locations ?? []);
    if (locs.length) p.set("locations", locs.join(","));
    const qs = p.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };

  const move = (el: HTMLInputElement, dRow: number) => {
    const r = Number(el.dataset.r);
    const c = el.dataset.c;
    const next = gridRef.current?.querySelector<HTMLInputElement>(
      `input[data-r="${r + dRow}"][data-c="${c}"]`,
    );
    next?.focus();
  };

  const onKeyDown = (ev: React.KeyboardEvent<HTMLInputElement>) => {
    const el = ev.currentTarget;
    if (ev.key === "Enter" || ev.key === "ArrowDown") {
      ev.preventDefault();
      move(el, ev.shiftKey && ev.key === "Enter" ? -1 : 1);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      move(el, -1);
    }
  };

  const discard = () => {
    setEdits({});
    setNote("");
    setError(null);
  };

  const save = () => {
    setError(null);
    const cells = entries
      .filter((e) => e.kind === "cell")
      .map((e) => ({
        variantId: e.variantId,
        locationId: e.locationId as string,
        counted: parse(e.text) as number,
        from: e.from as number,
      }));
    const heldBack = entries
      .filter((e) => e.kind === "held")
      .map((e) => ({
        variantId: e.variantId,
        locationId: e.locationId as string,
        value: parse(e.text) as number,
        from: e.from as number,
      }));
    const byVariant = new Map<
      string,
      { variantId: string; reorderPoint?: unknown; reorderQuantity?: unknown }
    >();
    for (const e of entries) {
      if (e.kind === "cell" || e.kind === "held") continue;
      const r = byVariant.get(e.variantId) ?? { variantId: e.variantId };
      const field = { value: parse(e.text) ?? null, from: e.from };
      if (e.kind === "point") r.reorderPoint = field;
      else r.reorderQuantity = field;
      byVariant.set(e.variantId, r);
    }
    startTransition(async () => {
      const res = await saveBulkStock({
        cells,
        heldBack,
        reorders: [...byVariant.values()],
        note: note.trim() || undefined,
      });
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setEdits({});
      setNote("");
      const n = res.result.counted + res.result.heldBack + res.result.reordered;
      toast.add({ title: `Saved ${n} ${n === 1 ? "change" : "changes"}` });
    });
  };

  const inputCls =
    "h-8 w-20 rounded-md border-transparent bg-transparent px-2 text-right text-sm tabular-nums shadow-none";

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <form
          className="flex items-center gap-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            router.replace(urlFor({ q: search.trim().slice(0, 100) }));
          }}
        >
          <Input
            value={search}
            onChange={(ev) => setSearch(ev.target.value)}
            placeholder="Search product, variant or SKU"
            aria-label="Search variants"
            className="w-72"
          />
          <Button type="submit" variant="outline">
            <SearchIcon data-icon="inline-start" />
            Search
          </Button>
        </form>
        {locations.length > 1 ? (
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Locations</span>
            <ToggleGroup
              multiple
              variant="outline"
              size="sm"
              aria-label="Locations shown"
              value={visibleIds}
              onValueChange={(next: string[]) => {
                const chosen = next.length === 0 || next.length === locations.length ? null : next;
                router.replace(urlFor({ locations: chosen }));
              }}
            >
              {locations.map((l) => (
                <ToggleGroupItem key={l.id} value={l.id}>
                  {l.name}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        ) : null}
      </div>

      <div ref={gridRef} className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Product</TableHead>
              <TableHead>SKU</TableHead>
              {columns.map((l) => (
                <Fragment key={l.id}>
                  <TableHead className="text-right">{l.name} on hand</TableHead>
                  <TableHead className="text-right">{l.name} held back</TableHead>
                </Fragment>
              ))}
              <TableHead className="text-right">Reorder point</TableHead>
              <TableHead className="text-right">Reorder qty</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={columns.length * 2 + 4}
                  className="py-10 text-center text-muted-foreground"
                >
                  {q ? "No variants match that search." : "No counted stock yet."}
                </TableCell>
              </TableRow>
            ) : null}
            {rows.map((row, r) => (
              <TableRow key={row.variantId}>
                <TableCell>
                  <div className="font-medium">{row.productTitle}</div>
                  {row.variantTitle ? (
                    <div className="text-xs text-muted-foreground">{row.variantTitle}</div>
                  ) : null}
                </TableCell>
                <TableCell className="text-muted-foreground">{row.sku}</TableCell>
                {columns.map((l, c) => {
                  const level = row.levels[l.id] ?? { onHand: 0, committed: 0, heldBack: 0 };
                  const held = edits[keyOf("held", row.variantId, l.id)];
                  const heldErr = held ? problem(held) : null;
                  const edit = edits[keyOf("cell", row.variantId, l.id)];
                  const err = edit ? problem(edit) : null;
                  const to = edit ? parse(edit.text) : undefined;
                  const delta = typeof to === "number" && !err ? to - level.onHand : null;
                  return (
                    <Fragment key={l.id}>
                      <TableCell className="text-right align-top">
                        <div className="flex items-center justify-end gap-1">
                          {delta ? (
                            <span className="text-xs tabular-nums text-muted-foreground">
                              {delta > 0 ? `+${delta}` : delta}
                            </span>
                          ) : null}
                          <Input
                            inputMode="numeric"
                            autoComplete="off"
                            data-r={r}
                            data-c={c}
                            aria-label={`${row.sku} on hand at ${l.name}`}
                            aria-invalid={err ? true : undefined}
                            value={edit?.text ?? String(level.onHand)}
                            onFocus={(ev) => ev.currentTarget.select()}
                            onKeyDown={onKeyDown}
                            onChange={(ev) =>
                              setCell("cell", row, l.id, ev.target.value, level.onHand, level.committed)
                            }
                            className={cn(inputCls, edit && "bg-accent ring-1 ring-ring/40")}
                          />
                        </div>
                        <div
                          className={cn(
                            "pr-2 text-[11px] tabular-nums",
                            err ? "text-destructive" : "text-muted-foreground",
                          )}
                        >
                          {err ?? `${level.committed} committed`}
                        </div>
                      </TableCell>
                      <TableCell className="text-right align-top">
                        <div className="flex justify-end">
                          <Input
                            inputMode="numeric"
                            autoComplete="off"
                            data-r={r}
                            data-c={`h${c}`}
                            aria-label={`${row.sku} held back at ${l.name}`}
                            aria-invalid={heldErr ? true : undefined}
                            value={held?.text ?? String(level.heldBack)}
                            onFocus={(ev) => ev.currentTarget.select()}
                            onKeyDown={onKeyDown}
                            onChange={(ev) => setCell("held", row, l.id, ev.target.value, level.heldBack, 0)}
                            className={cn(inputCls, held && "bg-accent ring-1 ring-ring/40")}
                          />
                        </div>
                        {heldErr ? <div className="pr-2 text-[11px] text-destructive">{heldErr}</div> : null}
                      </TableCell>
                    </Fragment>
                  );
                })}
                {(["point", "qty"] as const).map((kind, k) => {
                  const base = kind === "point" ? row.reorderPoint : row.reorderQuantity;
                  const edit = edits[keyOf(kind, row.variantId)];
                  const err = edit ? problem(edit) : null;
                  return (
                    <TableCell key={kind} className="text-right align-top">
                      <div className="flex justify-end">
                        <Input
                          inputMode="numeric"
                          autoComplete="off"
                          data-r={r}
                          data-c={`r${k}`}
                          aria-label={`${row.sku} ${kind === "point" ? "reorder point" : "reorder quantity"}`}
                          aria-invalid={err ? true : undefined}
                          placeholder="–"
                          value={edit?.text ?? (base === null ? "" : String(base))}
                          onFocus={(ev) => ev.currentTarget.select()}
                          onKeyDown={onKeyDown}
                          onChange={(ev) => setCell(kind, row, undefined, ev.target.value, base, 0)}
                          className={cn(inputCls, edit && "bg-accent ring-1 ring-ring/40")}
                        />
                      </div>
                      {err ? <div className="pr-2 text-[11px] text-destructive">{err}</div> : null}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {pager}

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Nothing was saved</AlertTitle>
          <AlertDescription>
            {error}{" "}
            <Link
              href={urlFor({})}
              className="underline"
              onClick={(ev) => {
                ev.preventDefault();
                discard();
                router.refresh();
              }}
            >
              Discard my changes and reload
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      <div
        className={cn(
          "sticky bottom-0 flex flex-wrap items-center gap-3 rounded-xl border bg-background p-3 shadow-sm",
          !dirty && "opacity-70",
        )}
      >
        <span className="text-sm font-medium tabular-nums" aria-live="polite">
          {count} {count === 1 ? "change" : "changes"}
        </span>
        <Input
          value={note}
          onChange={(ev) => setNote(ev.target.value)}
          maxLength={500}
          placeholder="Note, e.g. March stocktake"
          aria-label="Note for the stock ledger"
          className="w-72 max-w-full"
        />
        <div className="ml-auto flex items-center gap-2">
          <Button type="button" variant="outline" onClick={discard} disabled={!dirty || pending}>
            Discard
          </Button>
          <Button type="button" onClick={save} disabled={!dirty || invalid || pending}>
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}
