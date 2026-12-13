import Image from "next/image";
import type { ProductPhoto } from "@/db";

/**
 * The public address of uploaded photos (R2_PUBLIC_URL), put in at build time by next.config.ts, which also
 * lets next/image fetch from it. Empty when photos aren't stored on R2. A build-time exception to reading
 * settings only in src/lib/security/env.ts (see the note there): this component also runs in the browser.
 */
const MEDIA_BASE = process.env.MEDIA_PUBLIC_BASE ?? "";

/** True for a src next/image may resize: a file under /public (or a local upload) or a photo on R2. */
const optimisable = (src: string) =>
  src.startsWith("/") || (MEDIA_BASE !== "" && src.startsWith(`${MEDIA_BASE}/`));

/**
 * One product photo, filling its parent (which must be `relative` and have a size). Files under /public and
 * photos uploaded to R2 go through next/image (resized per screen); photos on another host are shown as they
 * are (allow the host in CSP_IMG_ORIGINS). With no photo, a quiet panel with the product's initial.
 */
export function ProductImage({
  photo,
  title,
  sizes,
  eager,
}: {
  photo: ProductPhoto | undefined;
  title: string;
  /** How wide the photo is shown, e.g. "(min-width: 1024px) 560px, 100vw". */
  sizes: string;
  /** For the first picture on the page: load it straight away, don't wait for it to scroll into view. */
  eager?: boolean;
}) {
  if (!photo) {
    return (
      <span
        aria-hidden="true"
        className="absolute inset-0 grid place-items-center text-[clamp(40px,12vw,96px)] font-semibold text-foreground/15"
      >
        {title.trim().charAt(0).toUpperCase()}
      </span>
    );
  }
  if (optimisable(photo.src)) {
    return (
      <Image
        src={photo.src}
        alt={photo.alt}
        fill
        sizes={sizes}
        preload={eager}
        loading={eager ? "eager" : "lazy"}
        className="object-cover"
      />
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: a photo on another host, not resized by this app.
    <img
      src={photo.src}
      alt={photo.alt}
      loading={eager ? "eager" : "lazy"}
      className="absolute inset-0 size-full object-cover"
    />
  );
}
