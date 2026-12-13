import { ProductImage } from "@/components/catalog/ProductImage";
import type { ProductPhoto } from "@/db";

/** A small square picture of what's on a cart or order line: the variant's photo (CartLineView.photo). */
export function CartThumb({ photo, title }: { photo: ProductPhoto | undefined; title: string }) {
  return (
    <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-muted">
      <ProductImage photo={photo} title={title} sizes="176px" />
    </div>
  );
}
