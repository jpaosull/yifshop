// Choose one of the product's photos by its thumbnail (or none): radio buttons posted under `name`.
import { CheckIcon } from "lucide-react";

type Photo = { src: string; alt: string };

const tile =
  "group relative aspect-square cursor-pointer overflow-hidden rounded-md border bg-muted has-checked:border-primary has-checked:ring-2 has-checked:ring-primary has-focus-visible:ring-3 has-focus-visible:ring-ring/50";

export function PhotoChoice({
  labelledBy,
  name,
  defaultValue,
  photos,
  noneLabel,
}: {
  /** The id of the label naming this choice. */
  labelledBy?: string;
  name: string;
  defaultValue: string;
  photos: Photo[];
  /** What choosing no photo means, e.g. "The product's first photo". */
  noneLabel: string;
}) {
  return (
    <fieldset aria-labelledby={labelledBy} className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
      <label className={`${tile} grid place-items-center p-1 text-center text-xs text-muted-foreground`}>
        <input
          type="radio"
          name={name}
          value=""
          defaultChecked={defaultValue === ""}
          aria-label={noneLabel}
          className="sr-only"
        />
        {noneLabel}
      </label>
      {photos.map((p, i) => (
        <label key={p.src} className={tile} title={p.alt || `Photo ${i + 1}`}>
          <input
            type="radio"
            name={name}
            value={p.src}
            defaultChecked={defaultValue === p.src}
            aria-label={p.alt || `Photo ${i + 1}`}
            className="sr-only"
          />
          {/* biome-ignore lint/performance/noImgElement: a thumbnail of an arbitrary product photo URL. */}
          <img src={p.src} alt="" className="size-full object-cover" />
          <span className="absolute top-0.5 right-0.5 hidden rounded-full bg-primary p-0.5 text-primary-foreground group-has-checked:block">
            <CheckIcon className="size-3" />
          </span>
        </label>
      ))}
    </fieldset>
  );
}
