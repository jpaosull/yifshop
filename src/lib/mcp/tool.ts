// The shape of an MCP tool, and the helpers every tool uses. A tool never holds business logic of its own:
// reads call the same queries as the admin screens, and writes run the admin's own MutationSpecs through
// runAdminMutation (role check, zod, the change and its audit row in one transaction). The audit row's
// actor is the token's admin and its `via` names the token (withAuditVia, in ./index.ts).
import { eq, ilike, sql } from "drizzle-orm";
import type { z } from "zod";
import { locations, orders, products, productVariants, type StoreDb, type StoreTx } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import type { ApiTokenPrincipal, ApiTokenScope } from "@/lib/api-tokens";
import {
  type MutationOutcome,
  type MutationSpec,
  previewAdminMutation,
  runAdminMutation,
} from "@/lib/auth/admin/mutations";
import type { Permission } from "@/lib/auth/admin/roles";
import type { AdminIdentity, RequestMeta } from "@/lib/auth/admin/service";
import type { EmailSender } from "@/lib/auth/email";
import { money, toDecimalString } from "@/lib/money";

export type ToolContext = {
  db: StoreDb;
  principal: ApiTokenPrincipal;
  meta: RequestMeta;
  /** Email sender for what a tool sends after its commit (shipment emails). Tests pass a fake. */
  sender?: EmailSender;
};

export type ShopTool<S extends z.ZodObject = z.ZodObject> = {
  name: string;
  title: string;
  /** What it does, for the model. Says when its result holds customer-provided data. */
  description: string;
  /** The token scope it needs. */
  scope: ApiTokenScope;
  /** The admin role permission it needs: the same one as the admin screen it mirrors. */
  permission: Permission;
  input: S;
  /** True for reads. Writes preview first unless `confirm: true` (see change()). */
  readOnly: boolean;
  run: (ctx: ToolContext, input: z.output<S>) => Promise<unknown>;
};

export function defineTool<S extends z.ZodObject>(tool: ShopTool<S>): ShopTool<S> {
  return tool;
}

/** An amount for the model: minor units, currency, and the same amount as a decimal string. */
export function amount(amountMinor: number | null | undefined, currency: string) {
  if (amountMinor === null || amountMinor === undefined) return null;
  return {
    minor: amountMinor,
    currency,
    text: `${toDecimalString(money(amountMinor, currency))} ${currency}`,
  };
}

export const PREVIEW_NOTE =
  "Preview only: nothing has changed. Show this to the owner, and call the tool again with the same arguments, confirm: true and this previewToken to do it.";

/**
 * Run an admin MutationSpec for a write tool. Without `confirm` it is a preview: the same checks and the
 * same function run in a transaction that is rolled back, and what would change is returned. With
 * `confirm: true` it runs for real (and is audited). `after` runs only after a real commit.
 */
export async function change<S extends z.ZodType, R>(
  ctx: ToolContext,
  spec: MutationSpec<S>,
  fn: (c: { tx: StoreTx; admin: AdminIdentity; input: z.output<S> }) => Promise<MutationOutcome<R>>,
  form: Record<string, string | string[] | undefined>,
  confirm: boolean,
): Promise<
  | { status: "preview"; note: string; target?: unknown; before?: unknown; after?: unknown }
  | { status: "done"; result: R }
> {
  const clean = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== undefined)) as Record<
    string,
    string | string[]
  >;
  if (!confirm) {
    const out = await previewAdminMutation(ctx.db, ctx.principal.admin, spec, clean, fn);
    return {
      status: "preview",
      note: PREVIEW_NOTE,
      target: out.target,
      before: out.before,
      after: out.after,
    };
  }
  const result = await runAdminMutation(ctx.db, ctx.principal.admin, spec, clean, fn, ctx.meta);
  return { status: "done", result };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An order by its number ("SHOP-100001", any case) or id. */
export async function findOrder(db: StoreDb, ref: string) {
  const r = ref.trim();
  const [row] = await db
    .select({ id: orders.id, number: orders.number, status: orders.status })
    .from(orders)
    .where(UUID.test(r) ? eq(orders.id, r) : sql`upper(${orders.number}) = ${r.toUpperCase()}`)
    .limit(1);
  if (!row) throw new UserError(`No order ${r}`);
  return row;
}

/** A product by its slug or id. */
export async function findProduct(db: StoreDb, ref: string) {
  const r = ref.trim();
  const [row] = await db
    .select({ id: products.id, slug: products.slug, title: products.title })
    .from(products)
    .where(UUID.test(r) ? eq(products.id, r) : eq(products.slug, r.toLowerCase()))
    .limit(1);
  if (!row) throw new UserError(`No product ${r}. Use list_products to find its slug.`);
  return row;
}

/** A variant by SKU (any case) or id. */
export async function findVariant(db: StoreDb, ref: string) {
  const r = ref.trim();
  const [row] = await db
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      title: productVariants.title,
      productTitle: products.title,
      stock: productVariants.stock,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(UUID.test(r) ? eq(productVariants.id, r) : sql`upper(${productVariants.sku}) = ${r.toUpperCase()}`)
    .limit(1);
  if (!row) throw new UserError(`No variant with SKU ${r}. Use get_product to see a product's SKUs.`);
  return row;
}

/** A stock location by name (any case) or id; none given: the default location. */
export async function findLocation(db: StoreDb, ref: string | undefined) {
  const r = ref?.trim();
  const [row] = await db
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(
      !r
        ? eq(locations.isDefault, true)
        : UUID.test(r)
          ? eq(locations.id, r)
          : ilike(
              locations.name,
              r.replace(/[\\%_]/g, (c) => `\\${c}`),
            ),
    )
    .limit(1);
  if (!row) throw new UserError(r ? `No stock location called ${r}` : "This shop has no default location");
  return row;
}
