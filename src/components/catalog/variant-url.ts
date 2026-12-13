// Keeping a product URL in step with the variant picked on the page (pure: the picker runs it in the
// browser, the tests run it in Node). The page reads the URL back with resolveVariant on the server, so a
// shared link or a reload opens on the same choice. Other parameters (utm_*, ...) are left as they are.
import { type ShopProduct, type ShopVariant, variantSearchParams } from "@/lib/catalog/variant-select";

/**
 * The search part ("?size=m&colour=navy", or "" when there is nothing to say) for `variant`, starting from
 * the current one: any earlier `variant=` or option parameter is replaced, everything else is kept.
 */
export function variantSearch(
  current: string,
  product: Pick<ShopProduct, "options">,
  variant: ShopVariant,
): string {
  const params = new URLSearchParams(current);
  params.delete("variant");
  for (const o of product.options) {
    params.delete(o.param);
    params.delete(o.name);
  }
  for (const [k, v] of variantSearchParams(product, variant)) params.set(k, v);
  const s = params.toString();
  return s ? `?${s}` : "";
}
