"use client";
// A product's photos: one large, and the rest as thumbnails that swap it. The large photo is passed in
// already rendered for each one (server components), so this only decides which to show. On a product
// page it follows the variant picked (VariantContext): picking navy shows the navy photo.
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import { useVariant } from "./VariantContext";

export function Gallery({
  slides,
}: {
  slides: { key: string; label: string; large: ReactNode; thumb: ReactNode }[];
}) {
  const photo = useVariant()?.photo;
  const [at, setAt] = useState(() => photo?.index ?? 0);
  // A pick asked for another photo: move to it (state adjusted while rendering, not in an effect).
  const [seenSeq, setSeenSeq] = useState(photo?.seq ?? 0);
  if (photo && photo.seq !== seenSeq) {
    setSeenSeq(photo.seq);
    if (photo.index !== null && slides[photo.index]) setAt(photo.index);
  }
  const shown = slides[at] ?? slides[0];
  if (!shown) return null;
  return (
    <div className="flex flex-col gap-3">
      <div className="relative aspect-square overflow-hidden rounded-2xl bg-muted">{shown.large}</div>
      {slides.length > 1 ? (
        <ul className="grid grid-cols-5 gap-3">
          {slides.map((s, i) => (
            <li key={s.key}>
              <button
                type="button"
                onClick={() => setAt(i)}
                aria-label={`Show photo ${i + 1}: ${s.label}`}
                aria-pressed={i === at}
                className={cn(
                  "relative block aspect-square w-full cursor-pointer overflow-hidden rounded-lg bg-muted",
                  i === at ? "ring-2 ring-primary ring-offset-2" : "opacity-80 hover:opacity-100",
                )}
              >
                {s.thumb}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
