import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { adminExists } from "@/lib/auth/admin/setup";
import { getDb } from "@/lib/db";
import { env } from "@/lib/security/env";
import { SetupForm } from "./setup-form";

// Per-request render (database read + nonce CSP); see the segment layout.
export const instant = false;

export const metadata: Metadata = { title: "Set up your shop", robots: { index: false, follow: false } };

// First-run setup: only while the shop has no admin at all. After that it is gone for good.
export default async function AdminSetupPage({ searchParams }: PageProps<"/admin/setup">) {
  const sp = await searchParams;
  if (await adminExists(getDb())) notFound();
  const token = typeof sp.token === "string" ? sp.token.slice(0, 512) : "";
  return <SetupForm tokenRequired={env.setupToken() !== null} initialToken={token} />;
}
