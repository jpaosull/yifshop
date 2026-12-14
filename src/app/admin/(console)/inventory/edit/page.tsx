import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listLocations } from "@/lib/inventory";
import { bulkGrid } from "@/lib/inventory/bulk";
import { Page, Pager, sp } from "../../_components/ui";
import { BulkEditor } from "./bulk-editor";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function BulkEditPage({ searchParams }: PageProps<"/admin/inventory/edit">) {
  await requireAdmin("inventory:manage");
  const params = await searchParams;
  const q = sp(params.q)?.trim().slice(0, 100) || undefined;
  const page = Math.max(1, Number.parseInt(sp(params.page) ?? "1", 10) || 1);
  const db = getDb();
  const locations = (await listLocations(db)).filter((l) => l.active);
  const chosen = new Set((sp(params.locations) ?? "").split(",").filter(Boolean));
  const shown = locations.filter((l) => chosen.has(l.id));
  const visible = (shown.length ? shown : locations).map((l) => l.id);
  const { rows, hasMore } = await bulkGrid(db, { q, page });

  return (
    <Page
      title="Bulk edit stock"
      width="full"
      back={{ href: "/admin/inventory", label: "Inventory" }}
      subtitle="Type new on-hand counts, units held back from sale and reorder levels, then save them all at once."
    >
      <BulkEditor
        key="bulk-editor"
        rows={rows}
        locations={locations.map((l) => ({ id: l.id, name: l.name }))}
        visibleIds={visible}
        allVisible={shown.length === 0}
        q={q ?? ""}
        pager={
          <Pager
            page={page}
            hasMore={hasMore}
            path="/admin/inventory/edit"
            params={{ q, locations: shown.length ? shown.map((l) => l.id).join(",") : undefined }}
          />
        }
      />
    </Page>
  );
}
