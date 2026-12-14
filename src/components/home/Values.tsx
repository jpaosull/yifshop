import {
  GiftIcon,
  HeartIcon,
  LeafIcon,
  type LucideIcon,
  PencilIcon,
  RotateCcwIcon,
  TruckIcon,
} from "lucide-react";
import { shop } from "@/shop.config";

const ICONS: Record<string, LucideIcon> = {
  truck: TruckIcon,
  rotate: RotateCcwIcon,
  pencil: PencilIcon,
  heart: HeartIcon,
  leaf: LeafIcon,
  gift: GiftIcon,
};

/** A lemon band with wavy edges and up to four short points (shop.content.values). */
export function Values() {
  const values = shop.content?.values?.slice(0, 4);
  if (!values?.length) return null;
  return (
    <section aria-labelledby="values-heading" className="relative">
      <Wave className="rotate-180" />
      <div className="bg-accent px-6 py-10 text-accent-foreground sm:px-12">
        <h2 id="values-heading" className="sr-only">
          Why shop with us
        </h2>
        <ul className="grid gap-8 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(0,1fr))]">
          {values.map((v) => {
            const Icon = ICONS[v.icon] ?? HeartIcon;
            return (
              <li key={v.title} className="flex gap-4">
                <span className="grid size-12 shrink-0 place-items-center rounded-full bg-background shadow-[0_3px_0_0] shadow-foreground">
                  <Icon aria-hidden="true" className="size-6 text-primary" />
                </span>
                <div>
                  <p className="font-display text-xl font-semibold leading-tight">{v.title}</p>
                  <p className="mt-1 text-[15px] leading-snug">{v.body}</p>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      <Wave />
    </section>
  );
}

function Wave({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 1200 24"
      preserveAspectRatio="none"
      className={`block h-4 w-full fill-accent sm:h-6 ${className ?? ""}`}
    >
      <path d="M0 0c50 0 50 24 100 24S150 0 200 0s50 24 100 24S350 0 400 0s50 24 100 24S550 0 600 0s50 24 100 24S750 0 800 0s50 24 100 24S950 0 1000 0s50 24 100 24S1150 0 1200 0v0H0z" />
    </svg>
  );
}
