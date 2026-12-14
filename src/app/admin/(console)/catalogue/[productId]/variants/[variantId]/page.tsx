// One variant's full edit (or a new one, at variants/new): option values, SKU, barcode, photo, stock,
// weight, cost, prices and sale per market, margin, stock by location, and what of it is offered for sale
// (limited run, purchase limits, backorder). The aside lists the product's other
// variants to move between them, and holds the delete.
import { StarIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getProductAdmin } from "@/lib/catalog/admin";
import { getProductOptionsAdmin } from "@/lib/catalog/options-admin";
import { getDb } from "@/lib/db";
import { levelsForVariants } from "@/lib/inventory/queries-admin";
import { sellLimits } from "@/lib/selling/data";
import { cn } from "@/lib/utils";
import { ActionForm } from "../../../../_components/action-form";
import { Page, PageColumns, Section } from "../../../../_components/ui";
import { deleteVariantAndReturnAction } from "../../../variant-actions";
import { VariantAttributesSection } from "../../knowledge-section";
import { VariantSellingSection } from "../../selling-section";
import { VariantSection } from "../../variant-section";

export const instant = false;

export default async function VariantPage({
  params,
}: PageProps<"/admin/catalogue/[productId]/variants/[variantId]">) {
  const { admin } = await requireAdmin("catalogue:read");
  const { productId, variantId } = await params;
  const db = getDb();
  const [data, opts] = await Promise.all([
    getProductAdmin(db, productId),
    getProductOptionsAdmin(db, productId),
  ]);
  if (!data || !opts) notFound();
  const { product, variants } = data;
  const isNew = variantId === "new";
  const variant = isNew ? null : (variants.find((v) => v.id === variantId) ?? null);
  if (!isNew && !variant) notFound();
  const sku = variant?.sku ?? "";
  const canWrite = can(admin.role, "catalogue:write");
  if (isNew && !canWrite) notFound();
  const meta = opts.variants.find((v) => v.id === variantId);
  const levels =
    variant && variant.stock !== null && can(admin.role, "inventory:read")
      ? ((await levelsForVariants(db, [variant.id])).get(variant.id) ?? [])
      : null;
  const run = variant ? ((await sellLimits(db, [variant.id])).get(variant.id) ?? null) : null;
  const options = opts.options.map((o) => ({
    id: o.id,
    name: o.name,
    values: o.values.filter((v) => !v.archived || meta?.values[o.id] === v.id),
  }));
  const labelOf = (id: string) =>
    opts.variants.find((v) => v.id === id)?.label || variants.find((v) => v.id === id)?.title || "";
  const title = isNew ? "Add variant" : labelOf(variantId) || sku;
  const back = { href: `/admin/catalogue/${product.id}`, label: product.title };

  return (
    <Page
      title={title}
      subtitle={isNew ? product.title : `${product.title} · ${sku}`}
      back={back}
      badges={
        variant ? (
          <>
            {opts.defaultVariantId === variant.id ? <Badge variant="outline">Default</Badge> : null}
            {variant.active ? null : <Badge variant="neutral">Off</Badge>}
          </>
        ) : null
      }
    >
      <PageColumns
        aside={
          <>
            <Section title="Variants" flush>
              <ul className="flex flex-col py-1">
                {variants.map((v) => (
                  <li key={v.id}>
                    <Link
                      href={`/admin/catalogue/${product.id}/variants/${v.id}`}
                      aria-current={v.id === variantId ? "page" : undefined}
                      className={cn(
                        "flex items-center gap-2 px-4 py-1.5 text-sm hover:bg-muted",
                        v.id === variantId && "bg-accent font-medium",
                        !v.active && "text-muted-foreground",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{labelOf(v.id) || v.sku}</span>
                      {opts.defaultVariantId === v.id ? (
                        <StarIcon className="size-3.5 fill-current" aria-label="Default" />
                      ) : null}
                      <span className="font-mono text-xs text-muted-foreground">{v.sku}</span>
                    </Link>
                  </li>
                ))}
                {canWrite ? (
                  <li>
                    <Link
                      href={`/admin/catalogue/${product.id}/variants/new`}
                      aria-current={isNew ? "page" : undefined}
                      className={cn(
                        "flex px-4 py-1.5 text-sm font-medium hover:bg-muted",
                        isNew && "bg-accent",
                      )}
                    >
                      + Add variant
                    </Link>
                  </li>
                ) : null}
              </ul>
            </Section>
            {variant && canWrite ? (
              <Section
                title="Delete variant"
                description="Its prices, stock levels and history go with it. A variant that has been ordered or stocked can't be deleted: switch it off instead."
              >
                <ActionForm
                  action={deleteVariantAndReturnAction}
                  submit="Delete variant"
                  danger
                  confirm={`Delete ${variant.sku}? Customers can no longer pick it. This can't be undone.`}
                >
                  <input type="hidden" name="productId" value={product.id} />
                  <input type="hidden" name="variantId" value={variant.id} />
                </ActionForm>
              </Section>
            ) : null}
          </>
        }
      >
        <VariantSection
          productId={product.id}
          variant={variant ?? null}
          category={product.category}
          canWrite={canWrite}
          levels={levels}
          options={options}
          valueIds={meta?.values ?? {}}
          photos={product.photos}
          position={variants.reduce((n, v) => Math.max(n, v.position + 1), 0)}
        />
        {variant ? <VariantSellingSection variant={variant} run={run} canWrite={canWrite} /> : null}
        {variant ? (
          <VariantAttributesSection
            variantId={variant.id}
            attributes={variant.attributes}
            productAttributes={product.attributes}
            canWrite={canWrite}
          />
        ) : null}
      </PageColumns>
    </Page>
  );
}
