"use client";
// The Options card: a product's options (Size, Colour) with their values as chips; add an option with its
// values typed as tags; rename it, change how it is picked, drag (or move with the arrow buttons) options
// and values into order; delete with a confirmation that says what happens to the variants; swatches and
// the photo each value shows. Every change is one server action (variant-actions.ts), audited.
import {
  ArchiveRestoreIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  GripVerticalIcon,
  ImageIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { AdminOption, AdminOptionValue } from "@/lib/catalog/options-admin";
import { cn } from "@/lib/utils";
import {
  addOptionAction,
  addValueAction,
  deleteOptionAction,
  deleteValueAction,
  renameValueAction,
  reorderOptionsAction,
  reorderValuesAction,
  setValueImageAction,
  setValueSwatchAction,
  updateOptionAction,
} from "../variant-actions";
import { ConfirmDialog } from "./confirm-dialog";
import { useRun } from "./use-run";
import { moveItem, normaliseHex, plural, splitValues } from "./variant-helpers";

type Kind = AdminOption["kind"];
type Photo = { src: string; alt: string };
type Limits = { maxOptions: number; maxValuesPerOption: number; maxVariantsPerProduct: number };

const KINDS: { value: Kind; label: string; hint: string }[] = [
  { value: "buttons", label: "Buttons", hint: "Each value as a button" },
  { value: "swatch", label: "Swatches", hint: "A colour or small picture per value" },
  { value: "dropdown", label: "Dropdown", hint: "A list, for many values" },
];
const SUGGESTED_NAMES = ["Size", "Colour", "Material", "Style"];

const kindFor = (name: string): Kind => (/^colou?r$/i.test(name.trim()) ? "swatch" : "buttons");
const near = (n: number, max: number) => n >= Math.max(max - 1, Math.ceil(max * 0.8));

export function OptionsEditor({
  productId,
  options,
  limits,
  variantCount,
  photos,
  canWrite,
  singleVariantSku,
}: {
  productId: string;
  options: AdminOption[];
  limits: Limits;
  variantCount: number;
  photos: Photo[];
  canWrite: boolean;
  /** The SKU of the product's only variant, when it has exactly one: it takes the first values. */
  singleVariantSku: string | null;
}) {
  const { run } = useRun();
  const [order, setOrder] = useState(() => options.map((o) => o.id));
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  // Follow the server's order after a refresh (another tab, or our own change landing).
  const serverOrder = options.map((o) => o.id).join(",");
  useEffect(() => setOrder(serverOrder ? serverOrder.split(",") : []), [serverOrder]);
  const ordered = order.map((id) => options.find((o) => o.id === id)).filter((o): o is AdminOption => !!o);

  const saveOrder = (next: string[]) => {
    if (next.join(",") === order.join(",")) return;
    setOrder(next);
    void run(reorderOptionsAction, { productId, optionIds: next }).then((r) => {
      if (!r.ok) setOrder(options.map((o) => o.id));
    });
  };
  const move = (id: string, by: number) => {
    const i = order.indexOf(id);
    saveOrder(moveItem(order, i, i + by));
  };

  if (options.length === 0) {
    return adding ? (
      <AddOptionForm
        productId={productId}
        limits={limits}
        note={
          singleVariantSku
            ? `Your variant ${singleVariantSku} becomes the first value. Generate the other combinations afterwards.`
            : "Existing variants take the first value. Generate the other combinations afterwards."
        }
        onDone={() => setAdding(false)}
      />
    ) : (
      <Empty className="border border-dashed py-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <PlusIcon />
          </EmptyMedia>
          <EmptyTitle>Add options like size or colour</EmptyTitle>
          <EmptyDescription>
            Options are what customers choose between. Each combination of their values is a variant with its
            own SKU, price and stock.
          </EmptyDescription>
        </EmptyHeader>
        {canWrite ? (
          <EmptyContent>
            <Button onClick={() => setAdding(true)}>
              <PlusIcon data-icon="inline-start" />
              Add options like size or colour
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  }

  const optionsFull = options.length >= limits.maxOptions;
  const notes = [
    near(options.length, limits.maxOptions) ? `${options.length} of ${limits.maxOptions} options` : null,
    near(variantCount, limits.maxVariantsPerProduct)
      ? `${variantCount} of ${limits.maxVariantsPerProduct} variants`
      : null,
    ...options.map((o) => {
      const live = o.values.filter((v) => !v.archived).length;
      return near(live, limits.maxValuesPerOption)
        ? `${o.name}: ${live} of ${limits.maxValuesPerOption} values`
        : null;
    }),
  ].filter(Boolean);

  return (
    <div className="flex flex-col">
      <ul className="flex flex-col divide-y" aria-label="Options">
        {ordered.map((o, i) => (
          <li
            key={o.id}
            className={cn("py-3 first:pt-0", dragging === o.id && "opacity-50")}
            draggable={canWrite && editing === null}
            onDragStart={(e) => {
              setDragging(o.id);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", o.id);
            }}
            onDragOver={(e) => {
              if (!dragging || dragging === o.id) return;
              e.preventDefault();
              const from = order.indexOf(dragging);
              setOrder(moveItem(order, from, i));
            }}
            onDragEnd={() => {
              setDragging(null);
              saveOrder(order);
            }}
          >
            {editing === o.id ? (
              <OptionEditor
                option={o}
                productId={productId}
                photos={photos}
                limits={limits}
                isLast={options.length === 1}
                variantCount={variantCount}
                onClose={() => setEditing(null)}
              />
            ) : (
              <div className="flex items-start gap-2">
                {canWrite && options.length > 1 ? (
                  <div className="flex shrink-0 items-center">
                    <GripVerticalIcon className="size-4 cursor-grab text-muted-foreground" aria-hidden />
                    <div className="flex flex-col">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Move ${o.name} up`}
                        disabled={i === 0}
                        onClick={() => move(o.id, -1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Move ${o.name} down`}
                        disabled={i === ordered.length - 1}
                        onClick={() => move(o.id, 1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                    </div>
                  </div>
                ) : null}
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">{o.name}</span>
                    <Badge variant="outline">{KINDS.find((k) => k.value === o.kind)?.label}</Badge>
                  </div>
                  <ValueChips option={o} photos={photos} />
                </div>
                {canWrite ? (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Edit ${o.name}`}
                    onClick={() => setEditing(o.id)}
                  >
                    <PencilIcon data-icon="inline-start" />
                    Edit
                  </Button>
                ) : null}
              </div>
            )}
          </li>
        ))}
      </ul>
      {canWrite ? (
        adding ? (
          <div className="border-t pt-3">
            <AddOptionForm
              productId={productId}
              limits={limits}
              existingNames={options.map((o) => o.name)}
              note={`Every variant takes the first value. Generate the other combinations afterwards (${options.length + 1} options multiply the variants).`}
              onDone={() => setAdding(false)}
            />
          </div>
        ) : (
          <div className="border-t pt-3">
            <Button variant="ghost" size="sm" disabled={optionsFull} onClick={() => setAdding(true)}>
              <PlusIcon data-icon="inline-start" />
              {optionsFull ? `A product can have ${limits.maxOptions} options` : "Add another option"}
            </Button>
          </div>
        )
      ) : null}
      {notes.length > 0 ? (
        <p className="pt-3 text-xs text-muted-foreground">Limits: {notes.join(" · ")}.</p>
      ) : null}
    </div>
  );
}

/** A value's look in small: its swatch colour or picture, or nothing. */
function SwatchDot({
  value,
  className,
}: {
  value: Pick<AdminOptionValue, "swatchColor" | "swatchImage">;
  className?: string;
}) {
  if (value.swatchImage) {
    return (
      // biome-ignore lint/performance/noImgElement: a tiny swatch from an arbitrary product photo URL.
      <img
        src={value.swatchImage}
        alt=""
        className={cn("size-4 rounded-full border object-cover", className)}
      />
    );
  }
  if (value.swatchColor) {
    return (
      <span
        aria-hidden
        className={cn("size-4 shrink-0 rounded-full border", className)}
        style={{ backgroundColor: value.swatchColor }}
      />
    );
  }
  return null;
}

function ValueChips({ option, photos }: { option: AdminOption; photos: Photo[] }) {
  const live = option.values.filter((v) => !v.archived);
  const archived = option.values.filter((v) => v.archived);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {live.map((v) => (
        <span
          key={v.id}
          className="inline-flex h-6 items-center gap-1.5 rounded-md bg-muted px-2 text-xs font-medium"
          title={`${plural(v.variantCount, "variant")}${v.imageSrc ? `, shows ${photos.find((p) => p.src === v.imageSrc)?.alt || "a photo"}` : ""}`}
        >
          {option.kind === "swatch" ? <SwatchDot value={v} className="size-3" /> : null}
          {v.label}
          {v.imageSrc ? (
            <ImageIcon className="size-3 text-muted-foreground" aria-label="Has a photo" />
          ) : null}
        </span>
      ))}
      {archived.length > 0 ? (
        <span className="text-xs text-muted-foreground">
          {archived.length} archived ({archived.map((v) => v.label).join(", ")})
        </span>
      ) : null}
    </div>
  );
}

/** Values typed as tags: Enter or a comma makes one, Backspace on an empty field takes the last back. */
function TagInput({
  id,
  values,
  onChange,
  placeholder,
  invalid,
}: {
  id: string;
  values: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
  invalid?: boolean;
}) {
  const [text, setText] = useState("");
  const commit = (raw: string) => {
    const add = splitValues(raw, values);
    if (add.length > 0) onChange([...values, ...add]);
    setText("");
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the box focuses its field.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the field inside takes the keyboard.
    <div
      className={cn(
        "flex min-h-8 w-full flex-wrap items-center gap-1 rounded-lg border border-input bg-transparent px-1.5 py-1 text-sm focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        invalid && "border-destructive",
      )}
      onClick={(e) => (e.currentTarget.querySelector("input") as HTMLInputElement | null)?.focus()}
    >
      {values.map((v, i) => (
        <span
          key={v}
          className="inline-flex h-6 items-center gap-1 rounded-md bg-muted pr-0.5 pl-2 text-xs font-medium"
        >
          {v}
          <button
            type="button"
            className="rounded-sm p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={`Remove ${v}`}
            onClick={() => onChange(values.filter((_, j) => j !== i))}
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      <input
        id={id}
        value={text}
        aria-invalid={invalid || undefined}
        placeholder={values.length === 0 ? placeholder : "Add another"}
        className="h-6 min-w-24 flex-1 bg-transparent px-1 outline-none placeholder:text-muted-foreground"
        onChange={(e) => {
          const t = e.target.value;
          if (t.includes(",")) commit(t);
          else setText(t);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit(text);
          } else if (e.key === "Backspace" && text === "" && values.length > 0) {
            e.preventDefault();
            setText(values[values.length - 1] ?? "");
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => commit(text)}
        onPaste={(e) => {
          const t = e.clipboardData.getData("text");
          if (/[,\n]/.test(t)) {
            e.preventDefault();
            commit(`${text}${t}`);
          }
        }}
      />
    </div>
  );
}

function KindPicker({ value, onChange, id }: { value: Kind; onChange: (k: Kind) => void; id: string }) {
  return (
    <ToggleGroup
      id={id}
      variant="outline"
      size="sm"
      spacing={0}
      value={[value]}
      onValueChange={(v: unknown[]) => {
        const k = v[0] as Kind | undefined;
        if (k) onChange(k);
      }}
      aria-label="Display"
    >
      {KINDS.map((k) => (
        <ToggleGroupItem key={k.value} value={k.value} title={k.hint}>
          {k.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function AddOptionForm({
  productId,
  limits,
  existingNames = [],
  note,
  onDone,
}: {
  productId: string;
  limits: Limits;
  existingNames?: string[];
  note: string;
  onDone: () => void;
}) {
  const id = useId();
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("buttons");
  const [kindTouched, setKindTouched] = useState(false);
  const [values, setValues] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const suggestions = SUGGESTED_NAMES.filter(
    (n) =>
      !existingNames.some(
        (e) => e.toLowerCase() === n.toLowerCase() || (/^colou?r$/i.test(e) && /^colou?r$/i.test(n)),
      ),
  );
  const tooMany = values.length > limits.maxValuesPerOption;

  const submit = async () => {
    // Take a value still being typed, so it isn't lost on submit.
    const pendingText = (document.getElementById(`${id}-values`) as HTMLInputElement | null)?.value ?? "";
    const all = [...values, ...splitValues(pendingText, values)];
    if (!name.trim()) return setError("Name the option, e.g. Size");
    if (all.length === 0) return setError("Give it at least one value, e.g. S, M, L");
    setError(null);
    const r = await run(
      addOptionAction,
      { productId, name: name.trim(), kind, values: all },
      { inline: true },
    );
    if (r.ok) onDone();
    else setError(r.message);
  };

  return (
    <form
      className="flex flex-col gap-4 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>Option name</FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            maxLength={60}
            autoFocus
            placeholder="Size"
            onChange={(e) => {
              setName(e.target.value);
              if (!kindTouched) setKind(kindFor(e.target.value));
            }}
          />
          {name === "" && suggestions.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {suggestions.map((s) => (
                <Button
                  key={s}
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setName(s);
                    if (!kindTouched) setKind(kindFor(s));
                  }}
                >
                  {s}
                </Button>
              ))}
            </div>
          ) : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-values`}>Values</FieldLabel>
          <TagInput
            id={`${id}-values`}
            values={values}
            onChange={setValues}
            placeholder={/^colou?r$/i.test(name) ? "Natural, Navy" : "S, M, L"}
            invalid={tooMany}
          />
          <FieldDescription>
            Press Enter or type a comma after each value.{" "}
            {tooMany ? `At most ${limits.maxValuesPerOption}.` : ""}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-kind`}>Display in the shop</FieldLabel>
          <KindPicker
            id={`${id}-kind`}
            value={kind}
            onChange={(k) => {
              setKind(k);
              setKindTouched(true);
            }}
          />
          <FieldDescription>{KINDS.find((k) => k.value === kind)?.hint}.</FieldDescription>
        </Field>
      </FieldGroup>
      <p className="text-xs text-muted-foreground">{note}</p>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || tooMany}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          Add option
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function OptionEditor({
  option,
  productId,
  photos,
  limits,
  isLast,
  variantCount,
  onClose,
}: {
  option: AdminOption;
  productId: string;
  photos: Photo[];
  limits: Limits;
  isLast: boolean;
  variantCount: number;
  onClose: () => void;
}) {
  const id = useId();
  const { run, pending } = useRun();
  const [name, setName] = useState(option.name);
  const [kind, setKind] = useState<Kind>(option.kind);
  const [newValues, setNewValues] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const live = option.values.filter((v) => !v.archived);
  const archived = option.values.filter((v) => v.archived);
  const [order, setOrder] = useState(() => live.map((v) => v.id));
  const serverOrder = live.map((v) => v.id).join(",");
  useEffect(() => setOrder(serverOrder ? serverOrder.split(",") : []), [serverOrder]);
  const [dragging, setDragging] = useState<string | null>(null);
  const dirty = name.trim() !== option.name || kind !== option.kind;
  const full = live.length >= limits.maxValuesPerOption;

  const saveOrder = (next: string[]) => {
    if (next.join(",") === serverOrder) return;
    setOrder(next);
    void run(reorderValuesAction, { optionId: option.id, valueIds: next }).then((r) => {
      if (!r.ok) setOrder(serverOrder.split(","));
    });
  };
  const addValues = async (labels: string[]) => {
    for (const label of labels) {
      const r = await run(addValueAction, { optionId: option.id, label });
      if (!r.ok) return;
    }
    setNewValues([]);
  };

  return (
    <div className="flex flex-col gap-4 rounded-lg border p-3">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>Option name</FieldLabel>
          <Input id={`${id}-name`} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-kind`}>Display in the shop</FieldLabel>
          <KindPicker id={`${id}-kind`} value={kind} onChange={setKind} />
        </Field>
      </div>
      {dirty ? (
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={pending || !name.trim()}
            onClick={() => void run(updateOptionAction, { optionId: option.id, name: name.trim(), kind })}
          >
            Save name and display
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setName(option.name);
              setKind(option.kind);
            }}
          >
            Undo
          </Button>
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <Label className="text-sm">Values</Label>
        <ul className="flex flex-col gap-1" aria-label={`Values of ${option.name}`}>
          {order.map((vid, i) => {
            const v = live.find((x) => x.id === vid);
            if (!v) return null;
            return (
              <li
                key={v.id}
                draggable
                onDragStart={(e) => {
                  // Only drag by the row, not while selecting text in its field.
                  if ((e.target as HTMLElement).tagName === "INPUT") return e.preventDefault();
                  setDragging(v.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", v.id);
                }}
                onDragOver={(e) => {
                  if (!dragging || dragging === v.id) return;
                  e.preventDefault();
                  setOrder(moveItem(order, order.indexOf(dragging), i));
                }}
                onDragEnd={() => {
                  setDragging(null);
                  saveOrder(order);
                }}
                className={cn("rounded-md", dragging === v.id && "opacity-50")}
              >
                <ValueRow
                  value={v}
                  option={option}
                  productId={productId}
                  photos={photos}
                  first={i === 0}
                  last={i === order.length - 1}
                  onMove={(by) => saveOrder(moveItem(order, i, i + by))}
                />
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-2 pt-1 pl-12">
          <div className="flex-1">
            <TagInput
              id={`${id}-add`}
              values={newValues}
              onChange={setNewValues}
              placeholder={full ? `${option.name} has ${limits.maxValuesPerOption} values` : "Add value"}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={pending || full}
            onClick={() => {
              const typed = (document.getElementById(`${id}-add`) as HTMLInputElement | null)?.value ?? "";
              const all = [...newValues, ...splitValues(typed, newValues)].filter(
                (l) => !option.values.some((v) => !v.archived && v.label.toLowerCase() === l.toLowerCase()),
              );
              if (all.length > 0) void addValues(all);
            }}
          >
            <PlusIcon data-icon="inline-start" />
            Add
          </Button>
        </div>
        <p className="pl-12 text-xs text-muted-foreground">
          A new value has no variants yet: generate them in Variants below.
        </p>
      </div>

      {archived.length > 0 ? (
        <div className="flex flex-col gap-1">
          <Label className="text-sm">Archived</Label>
          <p className="text-xs text-muted-foreground">
            Hidden from the shop with their variants switched off. Restore to bring the value back; turn its
            variants on in the table.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {archived.map((v) => (
              <Button
                key={v.id}
                variant="outline"
                size="xs"
                disabled={pending}
                onClick={() =>
                  void run(addValueAction, {
                    optionId: option.id,
                    label: v.label,
                    swatchColor: v.swatchColor ?? "",
                    swatchImage: v.swatchImage ?? "",
                    imageSrc: v.imageSrc ?? "",
                  })
                }
              >
                <ArchiveRestoreIcon data-icon="inline-start" />
                Restore {v.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <Button variant="destructive" size="sm" onClick={() => setConfirmDelete(true)}>
          <Trash2Icon data-icon="inline-start" />
          Delete {option.name}
        </Button>
        <Button size="sm" onClick={onClose}>
          <CheckIcon data-icon="inline-start" />
          Done
        </Button>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${option.name}?`}
        danger
        confirm={`Delete ${option.name}`}
        description={
          isLast
            ? variantCount > 1
              ? `Without options a product has one variant, so this only works once all but one of the ${variantCount} variants are deleted.`
              : "The product goes back to a single variant with nothing to choose."
            : `Its values (${live.map((v) => v.label).join(", ")}) go, and every variant keeps its other values and is renamed without ${option.name}. If two variants would end up the same, nothing changes and you're told which.`
        }
        onConfirm={() => run(deleteOptionAction, { optionId: option.id }, { inline: true })}
      />
    </div>
  );
}

function ValueRow({
  value,
  option,
  productId: _productId,
  photos,
  first,
  last,
  onMove,
}: {
  value: AdminOptionValue;
  option: AdminOption;
  productId: string;
  photos: Photo[];
  first: boolean;
  last: boolean;
  onMove: (by: number) => void;
}) {
  const { run, pending } = useRun();
  const [label, setLabel] = useState(value.label);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [withVariants, setWithVariants] = useState<"archive" | "delete">("archive");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setLabel(value.label), [value.label]);
  const rename = () => {
    const next = label.trim();
    if (!next || next === value.label) return setLabel(value.label);
    void run(renameValueAction, { valueId: value.id, label: next }).then((r) => {
      if (!r.ok) setLabel(value.label);
    });
  };
  const used = value.variantCount;

  return (
    <div className="flex items-center gap-1.5">
      <GripVerticalIcon className="size-4 shrink-0 cursor-grab text-muted-foreground" aria-hidden />
      <div className="flex shrink-0">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Move ${value.label} up`}
          disabled={first}
          onClick={() => onMove(-1)}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Move ${value.label} down`}
          disabled={last}
          onClick={() => onMove(1)}
        >
          <ArrowDownIcon />
        </Button>
      </div>
      {option.kind === "swatch" ? <SwatchEditor value={value} photos={photos} /> : null}
      <Input
        ref={inputRef}
        value={label}
        maxLength={80}
        aria-label={`${option.name} value`}
        className="h-8 min-w-0 flex-1"
        onChange={(e) => setLabel(e.target.value)}
        onBlur={rename}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            inputRef.current?.blur();
          } else if (e.key === "Escape") {
            setLabel(value.label);
          }
        }}
      />
      <span className="hidden w-20 shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:inline">
        {plural(used, "variant")}
      </span>
      <PhotoPicker value={value} photos={photos} />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Delete ${value.label}`}
        disabled={pending}
        onClick={() => setConfirmDelete(true)}
      >
        <Trash2Icon />
      </Button>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${option.name}: ${value.label}?`}
        danger
        confirm={
          used === 0
            ? "Delete value"
            : withVariants === "archive"
              ? "Archive value and variants"
              : `Delete value and ${plural(used, "variant")}`
        }
        description={
          used === 0
            ? "No variant uses it, so nothing else changes."
            : `${plural(used, "variant")} ${used === 1 ? "uses" : "use"} ${value.label}. Choose what happens to ${used === 1 ? "it" : "them"}.`
        }
        onConfirm={() =>
          run(
            deleteValueAction,
            { valueId: value.id, variants: used === 0 ? "" : withVariants },
            { inline: true },
          )
        }
      >
        {used > 0 ? (
          <RadioGroup value={withVariants} onValueChange={(v) => setWithVariants(v as "archive" | "delete")}>
            <Label className="flex items-start gap-2 rounded-lg border p-3 font-normal">
              <RadioGroupItem value="archive" className="mt-0.5" />
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">Archive (recommended)</span>
                <span className="text-xs text-muted-foreground">
                  Switch the variants off and hide {value.label} from the shop. Orders and stock history stay;
                  add {value.label} again to restore it.
                </span>
              </span>
            </Label>
            <Label className="flex items-start gap-2 rounded-lg border p-3 font-normal">
              <RadioGroupItem value="delete" className="mt-0.5" />
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">Delete the variants too</span>
                <span className="text-xs text-muted-foreground">
                  Their prices and stock go with them. Refused if any has been ordered or stocked: archive
                  those instead.
                </span>
              </span>
            </Label>
          </RadioGroup>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

function SwatchEditor({ value, photos }: { value: AdminOptionValue; photos: Photo[] }) {
  const id = useId();
  const { run, pending } = useRun();
  const [open, setOpen] = useState(false);
  const [hex, setHex] = useState(value.swatchColor ?? "");
  const [image, setImage] = useState<string | null>(value.swatchImage);
  const colour = normaliseHex(hex);
  const invalid = hex.trim() !== "" && colour === null;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setHex(value.swatchColor ?? "");
          setImage(value.swatchImage);
        }
      }}
    >
      <PopoverTrigger
        render={
          <Button variant="outline" size="icon-sm" aria-label={`Swatch for ${value.label}`} title="Swatch" />
        }
      >
        {value.swatchColor || value.swatchImage ? (
          <SwatchDot value={value} />
        ) : (
          <span className="size-4 rounded-full border border-dashed border-muted-foreground" aria-hidden />
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <p className="text-sm font-medium">Swatch for {value.label}</p>
        <Field>
          <FieldLabel htmlFor={`${id}-hex`}>Colour</FieldLabel>
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label="Pick a colour"
              value={colour ?? "#ffffff"}
              onChange={(e) => setHex(e.target.value)}
              className="size-8 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5"
            />
            <Input
              id={`${id}-hex`}
              value={hex}
              placeholder="#1f2a44"
              aria-invalid={invalid || undefined}
              className="font-mono"
              onChange={(e) => setHex(e.target.value)}
            />
          </div>
          {invalid ? (
            <FieldDescription className="text-destructive">A colour like #1f2a44</FieldDescription>
          ) : null}
        </Field>
        {photos.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Or a picture</span>
            <PhotoGrid photos={photos} selected={image} onSelect={setImage} />
            <p className="text-xs text-muted-foreground">
              A picture shows instead of the colour (fabric, pattern).
            </p>
          </div>
        ) : null}
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={pending || invalid}
            onClick={() =>
              void run(setValueSwatchAction, {
                valueId: value.id,
                swatchColor: colour ?? "",
                swatchImage: image ?? "",
              }).then((r) => r.ok && setOpen(false))
            }
          >
            Save swatch
          </Button>
          {value.swatchColor || value.swatchImage ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() =>
                void run(setValueSwatchAction, { valueId: value.id, swatchColor: "", swatchImage: "" }).then(
                  (r) => r.ok && setOpen(false),
                )
              }
            >
              Clear
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function PhotoGrid({
  photos,
  selected,
  onSelect,
}: {
  photos: Photo[];
  selected: string | null;
  onSelect: (src: string | null) => void;
}) {
  return (
    <div className="grid grid-cols-4 gap-1.5">
      {photos.map((p) => (
        <button
          key={p.src}
          type="button"
          aria-pressed={selected === p.src}
          aria-label={p.alt || p.src}
          title={p.alt || p.src}
          onClick={() => onSelect(selected === p.src ? null : p.src)}
          className={cn(
            "relative aspect-square overflow-hidden rounded-md border bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            selected === p.src && "border-primary ring-2 ring-primary",
          )}
        >
          {/* biome-ignore lint/performance/noImgElement: a thumbnail of an arbitrary product photo URL. */}
          <img src={p.src} alt="" className="size-full object-cover" />
          {selected === p.src ? (
            <span className="absolute top-0.5 right-0.5 rounded-full bg-primary p-0.5 text-primary-foreground">
              <CheckIcon className="size-3" />
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** "Photo for this value": the product photo the shop switches to when this value is picked. */
function PhotoPicker({ value, photos }: { value: AdminOptionValue; photos: Photo[] }) {
  const { run, pending } = useRun();
  const [open, setOpen] = useState(false);
  const current = photos.find((p) => p.src === value.imageSrc);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={
              current
                ? `Photo for ${value.label}: ${current.alt || current.src}`
                : `Choose a photo for ${value.label}`
            }
            title="Photo for this value"
          />
        }
      >
        {current ? (
          // biome-ignore lint/performance/noImgElement: a thumbnail of an arbitrary product photo URL.
          <img src={current.src} alt="" className="size-6 rounded border object-cover" />
        ) : (
          <ImageIcon className="text-muted-foreground" />
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <p className="text-sm font-medium">Photo for {value.label}</p>
        <p className="text-xs text-muted-foreground">
          The shop shows this photo when a customer picks {value.label}.
        </p>
        {photos.length === 0 ? (
          <p className="text-sm text-muted-foreground">Add photos to the product (Media) first.</p>
        ) : (
          <PhotoGrid
            photos={photos}
            selected={value.imageSrc}
            onSelect={(src) =>
              void run(setValueImageAction, { valueId: value.id, imageSrc: src ?? "" }).then(
                (r) => r.ok && setOpen(false),
              )
            }
          />
        )}
        {pending ? <Spinner /> : null}
      </PopoverContent>
    </Popover>
  );
}
