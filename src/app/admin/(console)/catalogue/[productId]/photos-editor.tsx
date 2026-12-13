"use client";
// The Photos card on the product page: upload (drop files or "Add photos"), add by URL, reorder (drag, or the
// arrow buttons from the keyboard), make one the main photo, remove, and describe each one (alt text). The
// list is posted with the product form as `photos` (JSON) and saved, audited, by "Save product". Uploads go
// to /api/admin/media straight away; a photo removed here stays in storage until the daily cleanup.
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ImagePlusIcon,
  LinkIcon,
  StarIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { moveItem } from "./variant-helpers";

type Photo = { src: string; alt: string };
type Item = Photo & {
  /** Local id for React and drag-and-drop. */
  id: string;
  status: "ready" | "uploading" | "failed";
  /** 0 to 100 while uploading. */
  progress: number;
  error?: string;
  /** The file's name, for messages about an upload. */
  name?: string;
};

/** What the server takes; the browser shrinks bigger photos before sending them. */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
/** Longest side the browser shrinks a large photo to before uploading (the server stores at most 2000). */
const CLIENT_MAX_SIDE = 2400;
const ACCEPT = "image/jpeg,image/png,image/webp,image/avif";
/** Types the browser may decode and re-encode before upload (iPhone HEIC included, where the browser can). */
const DECODABLE = /^image\/(jpeg|png|webp|avif|heic|heif)$/;

/**
 * Alt text to start from: the product's title, with the colour when the file name names one of its colours
 * ("mug-navy.jpg" on a mug with a Navy colour: "Mug in Navy"). The owner edits it.
 */
/** Only https, same-site paths and local previews (blob:) are shown as thumbnails. */
function safeImageSrc(src: string | undefined): string | undefined {
  if (!src) return undefined;
  if (src.startsWith("blob:") || (src.startsWith("/") && !src.startsWith("//"))) return src;
  try {
    return new URL(src).protocol === "https:" ? src : undefined;
  } catch {
    return undefined;
  }
}

export function suggestAlt(title: string, fileName: string, colours: string[]): string {
  const name = fileName.toLowerCase().replace(/\.[a-z0-9]+$/, "");
  const words = ` ${name.replace(/[^a-z0-9]+/g, " ")} `;
  const colour = colours.find((c) => c.trim() && words.includes(` ${c.trim().toLowerCase()} `));
  return colour ? `${title} in ${colour}` : title;
}

/** The photo, shrunk to CLIENT_MAX_SIDE when it is larger or too heavy to send; otherwise the file itself. */
async function prepare(file: File): Promise<Blob> {
  if (!DECODABLE.test(file.type) || typeof createImageBitmap !== "function") return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file; // The server says what is wrong with it.
  }
  const longest = Math.max(bitmap.width, bitmap.height);
  const convert = !/^image\/(jpeg|png|webp|avif)$/.test(file.type);
  if (longest <= CLIENT_MAX_SIDE && file.size <= MAX_UPLOAD_BYTES && !convert) {
    bitmap.close();
    return file;
  }
  const scale = Math.min(1, CLIENT_MAX_SIDE / longest);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.9, 0.8, 0.7]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (blob && blob.size <= MAX_UPLOAD_BYTES) return blob;
  }
  return file;
}

function upload(
  productId: string,
  body: Blob,
  onProgress: (pct: number) => void,
): Promise<{ ok: true; src: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/admin/media?productId=${encodeURIComponent(productId)}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let data: { src?: string; error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 200 && data.src) resolve({ ok: true, src: data.src });
      else resolve({ ok: false, error: data.error ?? `Upload failed (${xhr.status})` });
    };
    xhr.onerror = () => resolve({ ok: false, error: "Upload failed: check the connection and try again" });
    xhr.send(body);
  });
}

export function PhotosEditor({
  productId,
  productTitle,
  photos,
  colours,
  canUpload,
  maxPhotos,
}: {
  productId: string;
  productTitle: string;
  photos: Photo[];
  /** The product's colour values, to suggest alt text from a file name. */
  colours: string[];
  /** False when no storage is set up (production without R2): add by URL only. */
  canUpload: boolean;
  maxPhotos: number;
}) {
  const id = useId();
  // Ids from the list position, so the server's render and the browser's agree (they are in the alt text
  // fields' ids); photos added later count on from there.
  const [items, setItems] = useState<Item[]>(() =>
    photos.map((p, i) => ({ ...p, id: `p${i}`, status: "ready", progress: 100 })),
  );
  const nextId = useRef(photos.length);
  const newId = () => `p${nextId.current++}`;
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const guard = useRef<HTMLInputElement>(null);
  const previews = useRef(new Map<string, string>());

  const busy = items.some((i) => i.status === "uploading");
  const ready = items.filter((i) => i.status === "ready");
  const room = maxPhotos - items.filter((i) => i.status !== "failed").length;

  // While a photo is still uploading the product can't be saved: the form's own validation stops it.
  useEffect(() => {
    guard.current?.setCustomValidity(busy ? "Wait for the photos to finish uploading" : "");
  }, [busy]);
  // Free the local previews when the card goes away.
  useEffect(() => {
    const map = previews.current;
    return () => {
      for (const u of map.values()) URL.revokeObjectURL(u);
    };
  }, []);

  const patch = (itemId: string, change: Partial<Item>) =>
    setItems((list) => list.map((i) => (i.id === itemId ? { ...i, ...change } : i)));

  const addFiles = async (files: File[]) => {
    setNotice(null);
    if (files.length === 0) return;
    const taken = files.slice(0, Math.max(0, room));
    if (taken.length < files.length) {
      setNotice(`A product can have ${maxPhotos} photos: ${files.length - taken.length} not added.`);
    }
    const added: Item[] = taken.map((f) => {
      const itemId = newId();
      previews.current.set(itemId, URL.createObjectURL(f));
      return {
        id: itemId,
        src: "",
        alt: suggestAlt(productTitle, f.name, colours),
        status: "uploading",
        progress: 0,
        name: f.name,
      };
    });
    setItems((list) => [...list, ...added]);
    // One at a time keeps each request small and the progress honest.
    for (const [n, item] of added.entries()) {
      const file = taken[n];
      if (!file) continue;
      const body = await prepare(file);
      const r = await upload(productId, body, (pct) => patch(item.id, { progress: pct }));
      if (r.ok) patch(item.id, { src: r.src, status: "ready", progress: 100 });
      else patch(item.id, { status: "failed", error: r.error });
    }
  };

  const addUrl = () => {
    const value = url.trim();
    if (!/^https:\/\/[^\s/]+\/\S*$/i.test(value) || value.length > 500) {
      setUrlError("An https:// link to a photo");
      return;
    }
    if (items.some((i) => i.src === value)) {
      setUrlError("That photo is already in the list");
      return;
    }
    if (room <= 0) {
      setUrlError(`A product can have ${maxPhotos} photos`);
      return;
    }
    const name = decodeURIComponent(new URL(value).pathname.split("/").pop() ?? "");
    setItems((list) => [
      ...list,
      {
        id: newId(),
        src: value,
        alt: suggestAlt(productTitle, name, colours),
        status: "ready",
        progress: 100,
      },
    ]);
    setUrl("");
    setUrlError(null);
  };

  const move = (itemId: string, to: number) =>
    setItems((list) => {
      const from = list.findIndex((i) => i.id === itemId);
      return from < 0 || to < 0 || to >= list.length ? list : moveItem(list, from, to);
    });
  const remove = (itemId: string) => {
    const preview = previews.current.get(itemId);
    if (preview) URL.revokeObjectURL(preview);
    previews.current.delete(itemId);
    setItems((list) => list.filter((i) => i.id !== itemId));
  };

  const posted: Photo[] = ready.map(({ src, alt }) => ({ src, alt: alt.trim() }));

  return (
    <div className="flex flex-col gap-4">
      <input type="hidden" name="photos" value={JSON.stringify(posted)} />
      {/* Not posted: only here so the browser refuses to submit while an upload is running. */}
      <input ref={guard} aria-hidden tabIndex={-1} className="sr-only" defaultValue="" />

      {items.length > 0 ? (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Photos, the first is the main one">
          {items.map((item, i) => {
            const src = safeImageSrc(item.status === "ready" ? item.src : previews.current.get(item.id));
            const label = item.alt.trim() || item.name || `Photo ${i + 1}`;
            return (
              <li
                key={item.id}
                draggable={item.status === "ready"}
                onDragStart={(e) => {
                  setDragging(item.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", item.id);
                }}
                onDragOver={(e) => {
                  if (!dragging || dragging === item.id) return;
                  e.preventDefault();
                  move(dragging, i);
                }}
                onDragEnd={() => setDragging(null)}
                className={cn(
                  "flex min-w-0 flex-col gap-2 rounded-lg border p-2",
                  dragging === item.id && "opacity-50",
                  item.status === "failed" && "border-destructive",
                )}
              >
                <div className="relative aspect-square cursor-grab overflow-hidden rounded-md bg-muted">
                  {src ? (
                    // biome-ignore lint/performance/noImgElement: an admin thumbnail of any photo URL or a local preview.
                    <img src={src} alt="" className="size-full object-cover" draggable={false} />
                  ) : null}
                  {i === 0 && item.status === "ready" ? (
                    <Badge className="absolute top-1.5 left-1.5">Main</Badge>
                  ) : null}
                  {item.status === "uploading" ? (
                    <div className="absolute inset-x-2 bottom-2 rounded-md bg-background/90 p-1.5">
                      <Progress value={item.progress} aria-label={`Uploading ${item.name ?? "photo"}`} />
                    </div>
                  ) : null}
                  {item.status === "failed" ? (
                    <div className="absolute inset-0 grid place-items-center bg-background/80 p-2 text-center">
                      <TriangleAlertIcon className="size-5 text-destructive" aria-hidden />
                    </div>
                  ) : null}
                </div>
                {item.status === "failed" ? (
                  <p role="alert" className="text-xs text-destructive">
                    {item.name ? `${item.name}: ` : ""}
                    {item.error}
                  </p>
                ) : (
                  <Field>
                    <FieldLabel htmlFor={`${id}-alt-${item.id}`} className="text-xs">
                      Alt text
                    </FieldLabel>
                    <Input
                      id={`${id}-alt-${item.id}`}
                      value={item.alt}
                      maxLength={300}
                      required
                      placeholder="What the photo shows"
                      aria-invalid={item.alt.trim() === "" || undefined}
                      onChange={(e) => patch(item.id, { alt: e.target.value })}
                    />
                  </Field>
                )}
                <div className="flex items-center gap-0.5">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Move ${label} earlier`}
                    title="Move earlier"
                    disabled={i === 0 || item.status !== "ready"}
                    onClick={() => move(item.id, i - 1)}
                  >
                    <ArrowLeftIcon />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Move ${label} later`}
                    title="Move later"
                    disabled={i === items.length - 1 || item.status !== "ready"}
                    onClick={() => move(item.id, i + 1)}
                  >
                    <ArrowRightIcon />
                  </Button>
                  {i > 0 && item.status === "ready" ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-label={`Make ${label} the main photo`}
                      onClick={() => move(item.id, 0)}
                    >
                      <StarIcon data-icon="inline-start" />
                      Make main
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="ml-auto"
                    aria-label={`Remove ${label}`}
                    title="Remove"
                    disabled={item.status === "uploading"}
                    onClick={() => remove(item.id)}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      {canUpload ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the button inside does the same from the keyboard.
        <div
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setDropping(true);
          }}
          onDragLeave={() => setDropping(false)}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setDropping(false);
            void addFiles([...e.dataTransfer.files]);
          }}
          className={cn(
            "flex flex-col items-center gap-2 rounded-lg border border-dashed p-6 text-center",
            dropping && "border-primary bg-accent",
          )}
        >
          <ImagePlusIcon className="size-6 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">Drop photos here, or</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={room <= 0}
            onClick={() => fileInput.current?.click()}
          >
            Add photos
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT}
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              void addFiles(files);
            }}
          />
          <p className="text-xs text-muted-foreground">
            JPEG, PNG, WebP or AVIF. Large photos are made smaller; location and camera details are removed.
          </p>
        </div>
      ) : (
        <Alert>
          <AlertDescription>
            Connect Cloudflare R2 to upload photos, see docs/deploy.md. You can still add photos by URL.
          </AlertDescription>
        </Alert>
      )}

      <Field data-invalid={urlError ? true : undefined}>
        <FieldLabel htmlFor={`${id}-url`}>Add by URL</FieldLabel>
        <div className="flex gap-2">
          <Input
            id={`${id}-url`}
            type="text"
            inputMode="url"
            value={url}
            placeholder="https://"
            aria-invalid={urlError ? true : undefined}
            onChange={(e) => {
              setUrl(e.target.value);
              setUrlError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addUrl();
              }
            }}
          />
          <Button type="button" variant="outline" onClick={addUrl} disabled={url.trim() === ""}>
            <LinkIcon data-icon="inline-start" />
            Add
          </Button>
        </div>
        {urlError ? (
          <FieldError>{urlError}</FieldError>
        ) : (
          <FieldDescription>
            For a photo hosted elsewhere (https only). Allow its host in CSP_IMG_ORIGINS.
          </FieldDescription>
        )}
      </Field>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        {notice ??
          `${ready.length} of ${maxPhotos} photos. The first is the main one; drag or use the arrows to reorder. Changes are kept when you save the product.`}
      </p>
    </div>
  );
}
