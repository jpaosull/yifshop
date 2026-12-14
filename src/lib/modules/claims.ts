// Product columns that belong to a module but live on core's tables (they were there before modules, and
// moving them would need a migration that breaks existing shops). With the module installed it reads them;
// with it removed nothing would, so a product still marked by it must not be sold: core treats such a
// variant as not sellable (src/lib/catalog/sellable.ts). This is the one place core names them.
import { isNotNull, or, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { products, productVariants } from "@/db";
import { moduleInstalled } from "./registry";

/** Which module owns which product columns. */
const OWNED_PRODUCT_COLUMNS = [
  { module: "age-restricted", columns: [products.restricted, products.minAge] },
  { module: "pharmacy", columns: [products.medicine] },
] as const;

/** SQL, true when nothing marks the row's product for a module that isn't installed. */
function claimsMetSql(): SQL {
  const orphaned = OWNED_PRODUCT_COLUMNS.filter((o) => !moduleInstalled(o.module)).flatMap((o) =>
    o.columns.map((c) => isNotNull(c)),
  );
  if (orphaned.length === 0) return sql`true`;
  return sql`NOT EXISTS (SELECT 1 FROM ${products} WHERE ${products.id} = ${productVariants.productId} AND (${or(...orphaned)}))`;
}

/**
 * For a query on product_variants: true when the variant's product needs no missing module. Worked out when
 * the query is built, so it follows the installed modules (and a test's override).
 */
export const moduleClaimsMet: SQLWrapper = { getSQL: () => claimsMetSql() };
