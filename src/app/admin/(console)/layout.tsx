import type { Metadata } from "next";
import { headers } from "next/headers";
import { LogoMark } from "@/app/_brand/logo";
import { adminSections, can, type Permission } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { shop } from "@/shop.config";
import { AdminShell } from "./_components/admin-shell";

export const instant = false;

// Screens that have no entry in adminSections() (lib/auth/admin/roles.ts) but still belong in the nav.
const EXTRA_SECTIONS: { slug: string; title: string; permission: Permission }[] = [
  { slug: "audit", title: "Audit log", permission: "audit:read" },
  { slug: "admins", title: "Admin users", permission: "admins:manage" },
];

export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };

// The layout check decides what the shell shows. It is NOT the security boundary: every page calls
// requireAdmin with its own permission, and every action re-checks inside the action.
export default async function AdminConsoleLayout({ children }: { children: React.ReactNode }) {
  const { admin } = await requireAdmin();
  // Set by src/proxy.ts. Base UI stamps it on the few inline <style>/<script> tags it renders.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const sections = [...adminSections(), ...EXTRA_SECTIONS]
    .filter((s) => can(admin.role, s.permission))
    .map(({ slug, title }) => ({ slug, title }));
  return (
    // data-admin switches the page to the admin theme (see src/app/globals.css).
    <div data-admin className="contents">
      <AdminShell
        nonce={nonce}
        shopName={shop.name}
        admin={{ email: admin.email, role: admin.role }}
        sections={sections}
        brand={
          <>
            <LogoMark size={28} className="shrink-0 text-topbar-muted" />
            <span className="truncate">{shop.name}</span>
          </>
        }
      >
        {children}
      </AdminShell>
    </div>
  );
}
