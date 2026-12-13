import { connection } from "next/server";

// Rendered per request, never from a prerendered shell: this section uses the strict nonce CSP (see
// src/lib/security/csp.ts), which a static shell can't carry.
export const instant = false;

export default async function Layout({ children }: LayoutProps<"/[market]/checkout">) {
  await connection();
  return children;
}
