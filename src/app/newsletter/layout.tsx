import type { Metadata } from "next";
import { connection } from "next/server";
import { PANEL } from "@/components/layout/panel";
import { SiteChrome } from "@/components/layout/SiteChrome";
import { Card } from "@/components/ui/card";

// The confirm and unsubscribe pages carry a token in the URL: rendered per request with the strict nonce
// CSP and no Referer (src/proxy.ts), never indexed.
export const instant = false;

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function NewsletterLayout({ children }: LayoutProps<"/newsletter">) {
  await connection();
  return (
    <SiteChrome>
      <main id="main" className="w-full px-4 py-10 sm:px-6 sm:py-16">
        <Card
          className={`mx-auto w-full max-w-[480px] items-center text-center ${PANEL} sm:[--card-spacing:--spacing(8)]`}
        >
          {children}
        </Card>
      </main>
    </SiteChrome>
  );
}
