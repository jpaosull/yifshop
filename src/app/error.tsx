"use client";

import { shop } from "@/shop.config";
import { Oops } from "./_brand/oops";

/** Errors in pages outside a market section, and in the market layout itself. */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <>
      <title>{`Something went wrong | ${shop.name}`}</title>
      <Oops error={error} retry={retry} />
    </>
  );
}
