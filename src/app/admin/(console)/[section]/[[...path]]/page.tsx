import { ConstructionIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { adminSections, type Permission } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { moduleAdminPage } from "@/lib/modules/pages";
import { Page, Section } from "../../_components/ui";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

// A module's admin pages (src/modules, ShopModule.admin.sections): /admin/<slug>, /admin/<slug>/<page> and
// /admin/<slug>/<id> (the pharmacy module's queue, ingredients and review). The section's permission is
// checked here first; each page may check a stricter one. Any other section in the nav without a screen of its own gets a placeholder; core's real
// screens are static routes, which win over this one.
export default async function AdminSectionPage({ params }: PageProps<"/admin/[section]/[[...path]]">) {
  const { section: slug, path = [] } = await params;
  const owned = await moduleAdminPage(slug, path);
  if (owned === "not_found") notFound();
  if (owned) {
    // The section's permission, checked here for every page of it; a page may check a stricter one.
    await requireAdmin(owned.permission as Permission);
    return <owned.Page param={owned.param} />;
  }

  const section = adminSections().find((s) => s.slug === slug);
  if (!section || path.length > 0) notFound();
  await requireAdmin(section.permission);
  return (
    <Page title={section.title}>
      <Section>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ConstructionIcon />
            </EmptyMedia>
            <EmptyTitle>Coming in the next build wave</EmptyTitle>
            <EmptyDescription>This section is not built yet.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Section>
    </Page>
  );
}
