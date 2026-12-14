"use client";
// A product card as drawn. The whole card links to the product (the title's link is stretched over it);
// the colour swatches under it are links of their own, above that, to the product with that colour picked.
// Hovering or focusing a swatch shows its photo in the card.
import Link from "next/link";
import { type ReactNode, useState } from "react";
import type { ProductPhoto } from "@/db";
import { cn } from "@/lib/utils";
import type { CardSwatches } from "./card-swatches";
import { ProductImage } from "./ProductImage";

const SIZES = "(min-width: 1024px) 380px, (min-width: 640px) 50vw, 100vw";

export function ProductCardView({
  href,
  title,
  summary,
  photos,
  swatches,
  badge,
  price,
  eager,
}: {
  href: string;
  title: string;
  summary: string;
  photos: ProductPhoto[];
  swatches: CardSwatches | null;
  badge: ReactNode;
  price: ReactNode;
  eager?: boolean;
}) {
  const [shown, setShown] = useState<number | null>(null);
  const hovered = shown !== null && shown !== 0 ? photos[shown] : undefined;
  return (
    <div className="group relative flex flex-col gap-3 text-foreground">
      <div className="relative aspect-square overflow-hidden rounded-3xl border-[3px] border-foreground bg-muted shadow-[5px_5px_0_0] shadow-foreground transition-transform motion-safe:rotate-(--tilt) motion-safe:group-hover:rotate-0 motion-safe:group-hover:-translate-y-1">
        <ProductImage photo={photos[0]} title={title} sizes={SIZES} eager={eager} />
        {hovered ? (
          <div className="absolute inset-0 bg-muted">
            <ProductImage photo={hovered} title={title} sizes={SIZES} eager />
          </div>
        ) : null}
        {badge}
      </div>
      <div>
        <h3 className="mt-1 text-xl leading-snug font-semibold">
          <Link
            href={href}
            className="text-foreground no-underline underline-offset-4 group-hover:underline after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
          >
            {title}
          </Link>
        </h3>
        {summary ? <p className="mt-0.5 text-[15px] text-muted-foreground">{summary}</p> : null}
        {price}
        {swatches ? (
          <ul
            aria-label={swatches.option.name}
            className="relative z-10 mt-3 flex flex-wrap items-center gap-1.5"
            onMouseLeave={() => setShown(null)}
          >
            {swatches.items.map((s) => (
              <li key={s.valueId}>
                <Link
                  href={`${href}?${s.query}`}
                  aria-label={`${title}, ${s.label}${s.soldOut ? " (sold out)" : ""}`}
                  title={s.label}
                  onMouseEnter={() => setShown(s.photoIndex)}
                  onFocus={() => setShown(s.photoIndex)}
                  onBlur={() => setShown(null)}
                  className="grid size-8 place-items-center rounded-full border border-transparent outline-none hover:border-primary focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "block size-6 rounded-full border border-foreground/15 bg-muted bg-cover bg-center",
                      s.soldOut && "opacity-50",
                    )}
                    style={{
                      backgroundColor: s.swatch?.color ?? undefined,
                      backgroundImage: s.swatch?.image ? `url(${JSON.stringify(s.swatch.image)})` : undefined,
                    }}
                  />
                </Link>
              </li>
            ))}
            {swatches.more > 0 ? (
              <li className="px-1 text-sm text-muted-foreground">
                <span aria-hidden="true">+{swatches.more}</span>
                <span className="sr-only">and {swatches.more} more</span>
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
