// Ask the interaction provider about an order's medicines, and turn its findings into the same shape as the
// shop's own rules: problems that block (per line) and reasons for a pharmacist. A provider that fails or
// is slow never lets an order through unchecked: the order goes to a pharmacist instead.
import type { InteractionProvider } from "./types";

const TIMEOUT_MS = 8_000;

export type InteractionResult = {
  /** Product id -> message, for findings that block. */
  blocks: Map<string, string>;
  review: string[];
};

export async function runInteractionCheck(
  provider: InteractionProvider | null,
  items: {
    productId: string;
    title: string;
    ingredients: { name: string; strength: number; unit: string }[];
  }[],
): Promise<InteractionResult> {
  const out: InteractionResult = { blocks: new Map(), review: [] };
  if (!provider || items.length < 1) return out;
  try {
    const findings = await Promise.race([
      provider.check(items),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS)),
    ]);
    for (const f of findings) {
      const message = f.message.slice(0, 300);
      if (f.action === "block") {
        for (const id of f.productIds) if (!out.blocks.has(id)) out.blocks.set(id, message);
      } else {
        out.review.push(`Interaction check (${provider.name}): ${message}`);
      }
    }
  } catch (err) {
    console.error(
      "Medicine interaction check failed",
      provider.name,
      err instanceof Error ? err.message : "",
    );
    out.review.push(`Interaction check (${provider.name}) could not be run: check by hand`);
  }
  return out;
}
