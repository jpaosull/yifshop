import type { Metadata } from "next";
import { connection } from "next/server";
import { SiteChrome } from "@/components/layout/SiteChrome";

// Private pages render per request: they read the session and use the strict nonce CSP, which a
// prerendered shell can't carry.
export const instant = false;

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function AccountLayout({ children }: LayoutProps<"/account">) {
  await connection();
  return (
    <SiteChrome>
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6 sm:py-14">{children}</div>
    </SiteChrome>
  );
}
