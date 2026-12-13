import type { Metadata } from "next";
import { connection } from "next/server";
import { LogoMark } from "@/app/_brand/logo";
import { shop } from "@/shop.config";

// Admin pages render per request (session reads + strict nonce CSP), never from a prerendered shell.
export const instant = false;

export const metadata: Metadata = { title: "Admin sign-in", robots: { index: false, follow: false } };

export default async function AdminAuthLayout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <main
      data-admin
      className="flex min-h-svh flex-col items-center justify-center gap-6 bg-frame px-4 py-12"
    >
      <div className="flex items-center gap-2 text-lg font-semibold">
        <LogoMark size={32} className="shrink-0" />
        <span>{shop.name}</span>
      </div>
      <div className="w-full max-w-sm">{children}</div>
    </main>
  );
}
