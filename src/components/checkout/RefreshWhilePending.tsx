"use client";
// While a payment is confirming, re-render the page every few seconds (bounded) until the order exists.
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export function RefreshWhilePending({
  everyMs = 2500,
  maxTries = 12,
  slowMessage = "This is taking longer than usual. Your confirmation email will follow shortly.",
}: {
  everyMs?: number;
  maxTries?: number;
  /** Shown once the page stops refreshing. */
  slowMessage?: string;
}) {
  const router = useRouter();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (tries >= maxTries) return;
    const t = setTimeout(() => {
      router.refresh();
      setTries((n) => n + 1);
    }, everyMs);
    return () => clearTimeout(t);
  }, [tries, everyMs, maxTries, router]);
  return tries >= maxTries ? <p className="text-base">{slowMessage}</p> : null;
}
