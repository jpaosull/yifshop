import type { Metadata } from "next";
import { Lost, Wordmark } from "./_brand/lost";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

/** Unmatched URLs and notFound() outside a market section. Next.js sends it with status 404. */
export default function NotFound() {
  return (
    <>
      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-[1320px] items-center px-4 py-3 sm:px-6">
          <Wordmark />
        </div>
      </header>
      <Lost />
    </>
  );
}
