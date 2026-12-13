"use client";
// The header's cart link with an item count badge. The first count comes from the server (CartCount);
// later counts arrive through the cart-count event so the badge stays right after adding or removing.
import { ShoppingBagIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CART_COUNT_EVENT, type CartCountDetail } from "./cart-count-event";

export function CartLink({ href, market, count }: { href: string; market: string; count: number | null }) {
  const [n, setN] = useState(count);
  useEffect(() => setN(count), [count]);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<CartCountDetail>).detail;
      if (d?.market === market) setN(d.count);
    };
    window.addEventListener(CART_COUNT_EVENT, on);
    return () => window.removeEventListener(CART_COUNT_EVENT, on);
  }, [market]);
  return <CartLinkView href={href} count={n} />;
}

/** Also the Suspense fallback (no count yet), so the shell and the streamed link look the same. */
export function CartLinkView({ href, count }: { href: string; count: number | null }) {
  const shown = count && count > 0 ? (count > 99 ? "99+" : String(count)) : null;
  return (
    <Button
      nativeButton={false}
      render={<Link href={href} />}
      variant="outline"
      size="xl"
      shape="pill"
      className="relative h-10 w-10 border-primary bg-transparent px-0 text-[15px] shadow-none hover:bg-primary hover:text-primary-foreground sm:w-auto sm:px-4"
    >
      <ShoppingBagIcon aria-hidden="true" />
      <span className="sr-only sm:not-sr-only">Cart</span>
      {shown ? (
        <>
          <Badge
            aria-hidden="true"
            className="-top-1.5 -right-1.5 absolute h-5 min-w-5 bg-ring px-1 font-bold text-[11px] text-white tabular-nums ring-2 ring-background"
          >
            {shown}
          </Badge>
          <span className="sr-only">
            , {count} {count === 1 ? "item" : "items"}
          </span>
        </>
      ) : null}
    </Button>
  );
}
