import { ConstructionIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { adminSections } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { shopModules } from "@/lib/modules/registry";
import { Page, Section } from "../../_components/ui";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

// A module's admin pages (src/modules, ShopModule.admin.sections): /admin/<slug>, /admin/<slug>/<page> and
// /admin/<slug>/<id> (the pharmacy module's queue, ingredients and review). Each page checks its own
// permission. Any other section in the nav without a screen of its own gets a placeholder; core's real
// screens are static routes, which win over this one.
export default async function AdminSectionPage({ params }: PageProps<"/admin/[section]/[[...path]]">) {
  const { section: slug, path = [] } = await params;
  const owned = shopModules()
    .flatMap((m) => m.admin?.sections ?? [])
    .find((s) => s.slug === slug);
  if (owned) {
    if (path.length > 1) notFound();
    const pages = await owned.pages();
    const key = path[0] ?? "";
    const Found = pages[key] ?? (key ? pages[":id"] : undefined);
    if (!Found) notFound();
    return <Found param={key || undefined} />;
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
