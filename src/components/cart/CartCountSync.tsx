"use client";
// Rendered by the cart page: passes the count it just read to the header badge (see cart-count-event.ts).
import { useEffect } from "react";
import { announceCartCount } from "./cart-count-event";

export function CartCountSync({ market, count }: { market: string; count: number }) {
  useEffect(() => {
    announceCartCount(market, count);
  }, [market, count]);
  return null;
}
