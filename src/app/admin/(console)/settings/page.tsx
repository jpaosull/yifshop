import { ArrowUpCircleIcon } from "lucide-react";
import Link from "next/link";
import { adminNav, can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { navIcon } from "../_components/nav-icons";
import { Page } from "../_components/ui";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

// The index of the shop's settings screens: every section with `area: "settings"` in ADMIN_SECTIONS (and a
// module's, see ShopModule.admin.sections) that this admin may open. The sidebar shows Settings as one item.
export default async function AdminSettingsPage() {
  const { admin } = await requireAdmin("dashboard:view");
  const { settings } = adminNav(admin.role);
  const cards = [
    ...settings.map((s) => ({
      key: s.slug,
      href: s.href,
      title: s.title,
      description: s.description,
      Icon: navIcon(s.icon),
    })),
    ...(can(admin.role, "admins:manage")
      ? [
          {
            key: "template-updates",
            href: "/admin#about",
            title: "Template updates",
            description: "The template version your shop runs, and how to take a new release.",
            Icon: ArrowUpCircleIcon,
          },
        ]
      : []),
  ];
  return (
    <Page
      title="Settings"
      subtitle="How the shop sells, delivers and is run. Every change is recorded in the audit log."
    >
      {cards.length === 0 ? (
        <p className="text-muted-foreground">Nothing here is available to your role.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {cards.map(({ key, href, title, description, Icon }) => (
            <li key={key} className="flex">
              <Link
                href={href}
                className="flex w-full items-start gap-3 rounded-xl bg-card p-4 text-sm shadow-sm ring-1 ring-foreground/10 transition-colors hover:bg-muted/50"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{title}</span>
                  {description ? <span className="text-muted-foreground">{description}</span> : null}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
