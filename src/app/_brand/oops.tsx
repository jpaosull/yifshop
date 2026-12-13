"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { WayBackHere } from "./market-links";

function digestOf(error: unknown): string | null {
  if (error && typeof error === "object" && "digest" in error && typeof error.digest === "string") {
    return error.digest;
  }
  return null;
}

/** The body of an error page: say sorry plainly, offer a retry and the ways back. */
export function Oops({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = digestOf(error);
  return (
    <main id="main" className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-16 sm:px-6 sm:py-24">
      <div className="max-w-[560px]">
        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Something went wrong
        </p>
        <h1 className="mt-3 text-[40px] leading-[1.05] sm:text-[56px]">Sorry, that did not load.</h1>
        <p className="mt-5 text-lg leading-relaxed text-muted-foreground">
          The fault is on our side, not yours. Trying again usually works. Nothing in your cart has been lost.
        </p>
        <div className="mt-9 flex flex-col gap-6">
          <div>
            <Button type="button" size="xl" shape="pill" onClick={() => retry()}>
              Try again
            </Button>
          </div>
          <WayBackHere />
        </div>
        {digest ? <p className="mt-10 text-sm text-muted-foreground">Reference: {digest}</p> : null}
      </div>
    </main>
  );
}
