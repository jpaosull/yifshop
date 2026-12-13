"use client";

import { Oops } from "@/app/_brand/oops";
import { shop } from "@/shop.config";

/** Errors in a market page: rendered inside the market layout, so the header and footer stay. */
export default function MarketError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <>
      <title>{`Something went wrong | ${shop.name}`}</title>
      <Oops error={error} retry={retry} />
    </>
  );
}
