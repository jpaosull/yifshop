import type { Metadata } from "next";
import { headers } from "next/headers";
import { LogoMark } from "@/app/_brand/logo";
import { countActiveExceptions } from "@/lib/admin-data/exceptions";
import { adminNav, can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { shop } from "@/shop.config";
import { AdminShell } from "./_components/admin-shell";

export const instant = false;

export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };

// The layout check decides what the shell shows. It is NOT the security boundary: every page calls
// requireAdmin with its own permission, and every action re-checks inside the action.
export default async function AdminConsoleLayout({ children }: { children: React.ReactNode }) {
  const { admin } = await requireAdmin();
  // Set by src/proxy.ts. Base UI stamps it on the few inline <style>/<script> tags it renders.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // The tree comes from ADMIN_SECTIONS and the installed modules' sections (src/lib/auth/admin/roles.ts).
  const nav = adminNav(admin.role);
  const exceptions = can(admin.role, "exceptions:resolve") ? await countActiveExceptions(getDb()) : 0;
  return (
    // data-admin switches the page to the admin theme (see src/app/globals.css).
    <div data-admin className="contents">
      <AdminShell
        nonce={nonce}
        shopName={shop.name}
        admin={{ email: admin.email, role: admin.role }}
        nav={nav}
        counts={{ exceptions }}
        canSeeTemplateUpdates={can(admin.role, "admins:manage")}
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
