"use client";
// The variant picked on a product page, shared by the parts that follow it: the gallery (the variant's
// photo), the picker and the buy form (price, stock, the button). The server picks the first one from the
// URL (resolveVariant), so the first render is already right; after that a pick only replaces the URL
// (history.replaceState: no new history entry, no scroll, no server round trip).
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import {
  defaultVariant,
  findVariant,
  photoIndexFor,
  pickValue,
  type Selection,
  type ShopProduct,
  type ShopVariant,
  selectionOf,
  variantById,
} from "@/lib/catalog/variant-select";
import { variantSearch } from "./variant-url";

/** What the browser needs of a product to pick a variant (no description, fields or photos). */
export type PickableProduct = Pick<
  ShopProduct,
  "slug" | "title" | "options" | "variants" | "matrix" | "defaultVariantId"
>;

type VariantContextValue = {
  product: PickableProduct;
  variant: ShopVariant | null;
  selection: Selection;
  /** Pick a value of an option; the other options move to a combination that exists when they must. */
  pick: (optionId: string, valueId: string) => void;
  /** The photo to show, and a counter that changes each time a pick asks the gallery to move to it. */
  photo: { index: number | null; seq: number };
  /** Options that moved by themselves on the last pick ("Size"), for the announcement. */
  moved: string[];
  /** Bumped on every pick, so the live region speaks only after the customer has done something. */
  picks: number;
};

const VariantContext = createContext<VariantContextValue | null>(null);

export function VariantProvider({
  product,
  initialVariantId,
  children,
}: {
  product: PickableProduct;
  /** The variant the server resolved from the URL. */
  initialVariantId: string | null;
  children: ReactNode;
}) {
  const [variantId, setVariantId] = useState(
    () => (variantById(product, initialVariantId) ?? defaultVariant(product))?.id ?? null,
  );
  const variant = variantById(product, variantId) ?? defaultVariant(product);
  const selection = useMemo(() => (variant ? selectionOf(product, variant) : {}), [product, variant]);
  const [photo, setPhoto] = useState(() => ({ index: photoIndexFor(product, selection), seq: 0 }));
  const [moved, setMoved] = useState<string[]>([]);
  const [picks, setPicks] = useState(0);

  const pick = useCallback(
    (optionId: string, valueId: string) => {
      const next = pickValue(product, selection, optionId, valueId);
      const found = findVariant(product, next);
      if (!found) return;
      setVariantId(found.id);
      setPicks((n) => n + 1);
      setMoved(
        product.options.filter((o) => o.id !== optionId && next[o.id] !== selection[o.id]).map((o) => o.name),
      );
      const index = photoIndexFor(product, next);
      setPhoto((p) => (index === null || index === p.index ? p : { index, seq: p.seq + 1 }));
      if (typeof window !== "undefined") {
        const url = `${window.location.pathname}${variantSearch(window.location.search, product, found)}${window.location.hash}`;
        // null, as the Next.js docs show: the router then keeps its own state and syncs to the new URL.
        window.history.replaceState(null, "", url);
      }
    },
    [product, selection],
  );

  const value = useMemo(
    () => ({ product, variant, selection, pick, photo, moved, picks }),
    [product, variant, selection, pick, photo, moved, picks],
  );
  return <VariantContext.Provider value={value}>{children}</VariantContext.Provider>;
}

/** The picked variant and how to change it. Null outside a VariantProvider. */
export function useVariant(): VariantContextValue | null {
  return useContext(VariantContext);
}
