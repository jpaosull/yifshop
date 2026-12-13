import type { Metadata } from "next";
import { Lost } from "@/app/_brand/lost";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

/** notFound() inside a market section (an unknown product, a date that is not servable): keeps the header. */
export default function MarketNotFound() {
  return <Lost />;
}
