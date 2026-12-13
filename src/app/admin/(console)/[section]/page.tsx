import { ConstructionIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ADMIN_SECTIONS } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { Page, Section } from "../_components/ui";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

// Placeholder for admin sections not built yet. Real screens replace this with their own static routes.
export default async function AdminSectionPlaceholder({ params }: PageProps<"/admin/[section]">) {
  const { section: slug } = await params;
  const section = ADMIN_SECTIONS.find((s) => s.slug === slug);
  if (!section) notFound();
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
