import { ArrowDownIcon } from "lucide-react";
import { shop } from "@/shop.config";

/**
 * The home page's opening: the tagline as a big rounded headline, with one word (shop.content.heroHighlight)
 * set on a lemon blob, the description under it, and a button down to the products.
 */
export function Hero() {
  const word = shop.content?.heroHighlight;
  const at = word ? shop.tagline.lastIndexOf(word) : -1;
  const headline =
    at >= 0 && word ? (
      <>
        {shop.tagline.slice(0, at)}
        <span className="relative inline-block whitespace-nowrap">
          <span
            aria-hidden="true"
            className="-inset-x-2 absolute inset-y-1 -z-10 -rotate-2 rounded-[40%_60%_55%_45%/60%_40%_60%_40%] bg-accent"
          />
          {word}
        </span>
        {shop.tagline.slice(at + word.length)}
      </>
    ) : (
      shop.tagline
    );
  return (
    <header className="relative isolate mb-12 overflow-hidden rounded-[2rem] bg-secondary px-6 py-12 sm:mb-16 sm:px-12 sm:py-20">
      <Blobs />
      <div className="relative max-w-[760px]">
        <h1 className="text-[clamp(40px,7vw,80px)] leading-[1.02] font-semibold">{headline}</h1>
        <p className="mt-5 max-w-[560px] text-lg leading-snug text-muted-foreground sm:text-xl">
          {shop.description}
        </p>
        <a
          href="#products"
          className="mt-8 inline-flex h-12 items-center gap-2 rounded-full bg-primary px-6 font-display text-lg font-medium text-primary-foreground no-underline shadow-[0_4px_0_0] shadow-foreground transition-transform hover:bg-primary/90 motion-safe:hover:-translate-y-0.5 motion-safe:active:translate-y-0.5"
        >
          See what's inside
          <ArrowDownIcon aria-hidden="true" className="size-5" />
        </a>
      </div>
    </header>
  );
}

/** Decoration: a sun, a cloud and some confetti, in theme colours. */
function Blobs() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 400 300"
      className="-right-16 -top-10 pointer-events-none absolute h-[120%] w-auto opacity-90 max-sm:opacity-40"
    >
      <circle cx="270" cy="90" r="70" className="fill-accent" />
      <path
        d="M150 210c0-22 18-40 40-40 6-24 28-42 54-42 31 0 56 25 56 56v1c17 3 30 18 30 35 0 20-16 36-36 36H186c-20 0-36-16-36-36z"
        className="fill-background"
      />
      <circle cx="110" cy="70" r="9" className="fill-primary" />
      <circle cx="360" cy="190" r="7" className="fill-ring" />
      <rect
        x="80"
        y="160"
        width="16"
        height="16"
        rx="4"
        transform="rotate(20 88 168)"
        className="fill-ring"
      />
      <rect
        x="350"
        y="40"
        width="14"
        height="14"
        rx="3"
        transform="rotate(-15 357 47)"
        className="fill-primary"
      />
    </svg>
  );
}
