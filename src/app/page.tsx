import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { DEFAULT_MARKET, MARKET_CODES, MARKETS, marketPath, pickMarket } from "@/lib/markets";
import { shop } from "@/shop.config";

export const metadata: Metadata = {
  alternates: { canonical: marketPath(DEFAULT_MARKET) },
};

/** Sends the visitor to their market: geo header first, then Accept-Language, else the default market. */
async function ChooseMarket(): Promise<null> {
  const h = await headers();
  const code = pickMarket({
    country: h.get("x-vercel-ip-country") ?? h.get("cf-ipcountry"),
    acceptLanguage: h.get("accept-language"),
  });
  redirect(marketPath(code));
  return null;
}

export default function Home() {
  return (
    <main id="main" className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-6 px-6 py-16">
      <h1 className="text-4xl">{shop.name}</h1>
      <p className="text-lg">Choose your country to see prices and delivery.</p>
      <ul className="flex flex-col gap-3">
        {MARKET_CODES.map((code) => (
          <li key={code}>
            <Link
              href={marketPath(code)}
              className="inline-flex h-12 items-center rounded-full bg-primary px-6 font-semibold text-primary-foreground no-underline hover:bg-primary/90"
            >
              {MARKETS[code].name}
            </Link>
          </li>
        ))}
      </ul>
      <Suspense fallback={null}>
        <ChooseMarket />
      </Suspense>
    </main>
  );
}
