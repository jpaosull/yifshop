"use client";
// Row editors for a product's attributes, questions and answers, and PDF downloads. Each keeps its rows in
// state and posts them as one JSON hidden field; the server validates the lot (src/lib/catalog/knowledge.ts).
import { FileTextIcon, PlusIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Attr = { label: string; value: string; unit: string };

/**
 * Label, value and unit rows. `suggested` are the category's template labels: shown as empty rows to fill
 * in; rows left without a value aren't saved.
 */
export function AttributesEditor({
  name = "attributes",
  initial,
  suggested,
  max,
  inherited,
}: {
  name?: string;
  initial: { label: string; value: string; unit?: string }[];
  suggested: { label: string; unit?: string }[];
  max: number;
  /** On a variant: the product's value for a label, shown as the placeholder. */
  inherited?: Record<string, string>;
}) {
  const id = useId();
  const [rows, setRows] = useState<Attr[]>(() => {
    const have = new Set(initial.map((a) => a.label.toLowerCase()));
    return [
      ...initial.map((a) => ({ label: a.label, value: a.value, unit: a.unit ?? "" })),
      ...suggested
        .filter((s) => !have.has(s.label.toLowerCase()))
        .map((s) => ({ label: s.label, value: "", unit: s.unit ?? "" })),
    ];
  });
  const set = (i: number, patch: Partial<Attr>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const posted = rows
    .filter((r) => r.label.trim() && r.value.trim())
    .map((r) => ({
      label: r.label.trim(),
      value: r.value.trim(),
      ...(r.unit.trim() ? { unit: r.unit.trim() } : {}),
    }));
  return (
    <div className="flex flex-col gap-2">
      {rows.length > 0 ? (
        <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,1fr)_auto] gap-2 text-xs font-medium text-muted-foreground sm:grid">
          <span>Label</span>
          <span>Value</span>
          <span>Unit</span>
          <span className="w-9" />
        </div>
      ) : null}
      {rows.map((r, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
          key={i}
          className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,1fr)_auto] gap-2"
        >
          <Input
            aria-label={`Label ${i + 1}`}
            id={`${id}-l${i}`}
            value={r.label}
            maxLength={60}
            placeholder="Metal"
            onChange={(e) => set(i, { label: e.target.value })}
          />
          <Input
            aria-label={`Value ${i + 1}`}
            value={r.value}
            maxLength={200}
            placeholder={inherited?.[r.label.trim().toLowerCase()] ?? "Sterling silver"}
            onChange={(e) => set(i, { value: e.target.value })}
          />
          <Input
            aria-label={`Unit ${i + 1}`}
            value={r.unit}
            maxLength={20}
            placeholder="g"
            onChange={(e) => set(i, { unit: e.target.value })}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Remove ${r.label || "row"}`}
            onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
          >
            <Trash2Icon />
          </Button>
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={rows.length >= max}
          onClick={() => setRows((rs) => [...rs, { label: "", value: "", unit: "" }])}
        >
          <PlusIcon data-icon="inline-start" />
          Add a row
        </Button>
      </div>
      <input type="hidden" name={name} value={JSON.stringify(posted)} />
    </div>
  );
}

type Faq = { question: string; answer: string };

export function FaqsEditor({ initial, max }: { initial: Faq[]; max: number }) {
  const [rows, setRows] = useState<Faq[]>(initial);
  const set = (i: number, patch: Partial<Faq>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const posted = rows
    .filter((r) => r.question.trim() && r.answer.trim())
    .map((r) => ({ question: r.question.trim(), answer: r.answer.trim() }));
  return (
    <div className="flex flex-col gap-3">
      {rows.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
        <div key={i} className="flex flex-col gap-2 rounded-lg border p-3">
          <div className="flex gap-2">
            <Input
              aria-label={`Question ${i + 1}`}
              value={r.question}
              maxLength={200}
              placeholder="Is it dishwasher safe?"
              onChange={(e) => set(i, { question: e.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove question ${i + 1}`}
              onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
            >
              <Trash2Icon />
            </Button>
          </div>
          <Textarea
            aria-label={`Answer ${i + 1}`}
            value={r.answer}
            maxLength={2000}
            rows={3}
            placeholder="Yes, on the top shelf."
            onChange={(e) => set(i, { answer: e.target.value })}
          />
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={rows.length >= max}
          onClick={() => setRows((rs) => [...rs, { question: "", answer: "" }])}
        >
          <PlusIcon data-icon="inline-start" />
          Add a question
        </Button>
      </div>
      <input type="hidden" name="faqs" value={JSON.stringify(posted)} />
    </div>
  );
}

type Doc = { src: string; name: string; bytes?: number };

function uploadPdf(
  productId: string,
  file: File,
): Promise<{ ok: true; doc: Doc } | { ok: false; error: string }> {
  const q = new URLSearchParams({ productId, kind: "document", name: file.name });
  return fetch(`/api/admin/media?${q}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  })
    .then(async (res) => {
      const data = (await res.json().catch(() => ({}))) as { src?: string; bytes?: number; error?: string };
      if (res.ok && data.src) {
        const name = file.name.replace(/\.pdf$/i, "").slice(0, 100) || "Download";
        return { ok: true as const, doc: { src: data.src, name, bytes: data.bytes } };
      }
      return { ok: false as const, error: data.error ?? `Upload failed (${res.status})` };
    })
    .catch(() => ({ ok: false as const, error: "Upload failed: check the connection and try again" }));
}

const sizeText = (bytes?: number) =>
  bytes === undefined
    ? ""
    : bytes < 1024 * 1024
      ? `${Math.max(1, Math.round(bytes / 1024))} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** PDFs listed on the product page. Uploading saves the file; "Save downloads" lists it on the product. */
export function DownloadsEditor({
  productId,
  initial,
  max,
  maxBytes,
  canUpload,
}: {
  productId: string;
  initial: Doc[];
  max: number;
  maxBytes: number;
  canUpload: boolean;
}) {
  const [docs, setDocs] = useState<Doc[]>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    setBusy(true);
    for (const f of Array.from(files).slice(0, max - docs.length)) {
      if (f.size > maxBytes) {
        setError(`${f.name} is too big: up to ${maxBytes / 1024 / 1024} MB`);
        continue;
      }
      const r = await uploadPdf(productId, f);
      if (r.ok) setDocs((ds) => [...ds, r.doc]);
      else setError(`${f.name}: ${r.error}`);
    }
    setBusy(false);
    if (fileRef.current) fileRef.current.value = "";
  }

  return (
    <div className="flex flex-col gap-3">
      {docs.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {docs.map((d, i) => (
            <li key={d.src} className="flex items-center gap-2">
              <FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <Input
                aria-label={`Name shown for download ${i + 1}`}
                value={d.name}
                maxLength={100}
                onChange={(e) =>
                  setDocs((ds) => ds.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
                }
              />
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{sizeText(d.bytes)}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove ${d.name}`}
                onClick={() => setDocs((ds) => ds.filter((_, j) => j !== i))}
              >
                <Trash2Icon />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No downloads.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {canUpload ? (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              className="sr-only"
              aria-label="Upload a PDF"
              onChange={(e) => onFiles(e.target.files)}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || docs.length >= max}
              onClick={() => fileRef.current?.click()}
            >
              <UploadIcon data-icon="inline-start" />
              {busy ? "Uploading…" : "Upload a PDF"}
            </Button>
          </>
        ) : null}
        <Input
          aria-label="Or a PDF address"
          className="max-w-xs"
          value={url}
          placeholder="https://…/care-guide.pdf"
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!url.trim() || docs.length >= max}
          onClick={() => {
            const src = url.trim();
            const name = decodeURIComponent(src.split("/").pop() ?? "").replace(/\.pdf$/i, "") || "Download";
            setDocs((ds) => [...ds, { src, name: name.slice(0, 100) }]);
            setUrl("");
          }}
        >
          Add by address
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <input type="hidden" name="downloads" value={JSON.stringify(docs)} />
    </div>
  );
}

/** A variant's own rows; the product's labels are offered as empty rows to override. */
export function VariantAttributesEditor({
  initial,
  productAttributes,
  max,
}: {
  initial: { label: string; value: string; unit?: string }[];
  productAttributes: { label: string; value: string; unit?: string }[];
  max: number;
}) {
  return (
    <AttributesEditor
      initial={initial}
      suggested={productAttributes.map((a) => ({ label: a.label, unit: a.unit }))}
      inherited={Object.fromEntries(
        productAttributes.map((a) => [a.label.toLowerCase(), `${a.value}${a.unit ? ` ${a.unit}` : ""}`]),
      )}
      max={max}
    />
  );
}
