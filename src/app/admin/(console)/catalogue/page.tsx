import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { listCategories, listProducts } from "@/lib/catalog/admin";
import { AVAILABILITY_LABELS } from "@/lib/catalog/availability";
import { loadOptions } from "@/lib/catalog/options";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { Badge, dateTime, IndexTable, Page, Pager, StatusBadge, sp } from "../_components/ui";
import { OptionSelect } from "./option-select";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function CataloguePage({ searchParams }: PageProps<"/admin/catalogue">) {
  const { admin } = await requireAdmin("catalogue:read");
  const params = await searchParams;
  const q = sp(params.q)?.trim().slice(0, 100) || undefined;
  const statusParam = sp(params.status);
  const status = statusParam === "draft" || statusParam === "live" ? statusParam : undefined;
  const category = sp(params.category)?.slice(0, 60) || undefined;
  const page = Math.max(1, Number.parseInt(sp(params.page) ?? "1", 10) || 1);
  const db = getDb();
  const [{ rows, hasMore }, categories] = await Promise.all([
    listProducts(db, { q, status, category, page }),
    listCategories(db),
  ]);
  const optionsOf = await loadOptions(
    db,
    rows.map((r) => r.id),
  );
  const canWrite = can(admin.role, "catalogue:write");
  const tabHref = (s?: string) => {
    const p = new URLSearchParams();
    if (s) p.set("status", s);
    if (q) p.set("q", q);
    if (category) p.set("category", category);
    const qs = p.toString();
    return qs ? `/admin/catalogue?${qs}` : "/admin/catalogue";
  };
  return (
    <Page
      title="Products"
      width="wide"
      subtitle="Products, their variants, prices per market and stock. A product shows in the shop once it is live and has a priced, active variant. A coming-soon product shows as soon as it is live."
      secondaryActions={
        <Button variant="outline" nativeButton={false} render={<Link href="/admin/catalogue/attributes" />}>
          Detail templates
        </Button>
      }
      primaryAction={
        canWrite ? (
          <Button nativeButton={false} render={<Link href="/admin/catalogue/new" />}>
            Add product
          </Button>
        ) : null
      }
    >
      <IndexTable
        tabs={[
          { label: "All", href: tabHref(), active: !status },
          { label: "Live", href: tabHref("live"), active: status === "live" },
          { label: "Draft", href: tabHref("draft"), active: status === "draft" },
        ]}
        toolbar={
          <form className="flex w-full flex-wrap items-center gap-2">
            {status ? <input type="hidden" name="status" value={status} /> : null}
            <Input
              name="q"
              defaultValue={q}
              placeholder="Search title, slug, search text"
              aria-label="Search products"
              className="w-72"
            />
            <OptionSelect
              name="category"
              label="Category"
              className="w-44"
              defaultValue={category ?? ""}
              options={[
                { value: "", label: "Any category" },
                ...categories.map((c) => ({ value: c, label: c })),
              ]}
            />
            <Button type="submit" variant="outline">
              Filter
            </Button>
          </form>
        }
        headings={[
          { label: "", className: "w-12" },
          "Product",
          "Status",
          { label: "Stock", align: "end" },
          { label: "Price", align: "end" },
          "Category",
          { label: "Order", align: "end" },
          { label: "Variants", align: "end" },
          "Updated",
        ]}
        empty={{
          title: "No products match",
          description: "Try a different search or filter, or add a product.",
        }}
        footer={
          <Pager page={page} hasMore={hasMore} path="/admin/catalogue" params={{ q, status, category }} />
        }
      >
        {rows.map((p) => (
          <TableRow key={p.id}>
            <TableCell>
              {p.photo ? (
                // biome-ignore lint/performance/noImgElement: small admin thumbnail of an arbitrary photo URL.
                <img src={p.photo} alt="" className="size-10 rounded-md border object-cover" loading="lazy" />
              ) : (
                <div className="size-10 rounded-md border bg-muted" aria-hidden />
              )}
            </TableCell>
            <TableCell>
              <Link href={`/admin/catalogue/${p.id}`} className="font-semibold hover:underline">
                {p.title}
              </Link>
              <div className="text-xs text-muted-foreground">{p.slug}</div>
            </TableCell>
            <TableCell>
              <div className="flex flex-wrap items-center gap-1">
                <StatusBadge status={p.status} />
                {p.onSale ? <Badge tone="success">Sale</Badge> : null}
                {p.availability === "available" ? null : (
                  <Badge tone="info">{AVAILABILITY_LABELS[p.availability]}</Badge>
                )}
              </div>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {p.available === null ? (
                <span className="text-muted-foreground">Not tracked</span>
              ) : (
                <>
                  <span className={p.available <= 0 ? "text-destructive" : undefined}>{p.available}</span>
                  {p.trackedCount < p.variantCount ? (
                    <div className="text-xs text-muted-foreground">
                      {p.trackedCount} of {p.variantCount} variants
                    </div>
                  ) : null}
                </>
              )}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {p.priceMin === null || p.priceMax === null
                ? ""
                : p.priceMin === p.priceMax
                  ? displayMinor(p.priceMin, p.priceCurrency)
                  : `${displayMinor(p.priceMin, p.priceCurrency)} - ${displayMinor(p.priceMax, p.priceCurrency)}`}
            </TableCell>
            <TableCell>{p.category}</TableCell>
            <TableCell className="text-right tabular-nums">{p.sortOrder}</TableCell>
            <TableCell className="text-right">
              <div className="tabular-nums">
                {p.variantCount} {p.variantCount === 1 ? "variant" : "variants"}
              </div>
              {optionsOf.get(p.id)?.length ? (
                <div className="text-xs text-muted-foreground">
                  {optionsOf
                    .get(p.id)
                    ?.map((o) => o.name)
                    .join(", ")}
                </div>
              ) : null}
            </TableCell>
            <TableCell>{dateTime(p.updatedAt)}</TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
