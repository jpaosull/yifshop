// How modules' products appear to search engines, feeds and AI assistants (src/lib/discoverability, the
// shopping MCP server): facts on the public product, a line in its llms text, the Google feed's exclusions,
// and the words core uses when it talks about all of them at once.

import type { PublicProductFacts } from "./extensions";
import { firstAnswer, shopModules } from "./registry";
import type { ModuleProduct } from "./types";

/** "a, b or c" (or "and"). */
export function listInWords(items: readonly string[], word: "and" | "or"): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)}`;
}

/** What the modules say their products are, for core's sentences: ["age-restricted products", "medicines"]. */
export function moduleProductNouns(): string[] {
  return shopModules().flatMap((m) => (m.discoverability?.noun ? [m.discoverability.noun] : []));
}

/** The checks the modules run at checkout, in words: ["date of birth", "health questions"]. */
export function moduleCheckoutChecks(): { what: string; kind: string }[] {
  return shopModules().flatMap((m) => (m.discoverability?.checkout ? [m.discoverability.checkout] : []));
}

/** The modules' facts about a product (`ageRestricted`, `medicine`), for its public view. */
export function modulePublicFacts(product: ModuleProduct): PublicProductFacts {
  return Object.assign({}, ...shopModules().map((m) => m.discoverability?.publicFacts?.(product) ?? {}));
}

/** The modules' lines for a product's llms text. */
export function moduleLlmsNotes(product: ModuleProduct): string[] {
  return shopModules().flatMap((m) => {
    const note = m.discoverability?.llmsNote?.(product);
    return note ? [note] : [];
  });
}

/** Why the Google feed leaves this product out (a module's reason), or null. */
export function moduleFeedExclusion(
  product: ModuleProduct,
  googleFeed: Record<string, boolean>,
): string | null {
  return firstAnswer((m) => m.discoverability?.googleFeedExclusion?.(product, googleFeed));
}
