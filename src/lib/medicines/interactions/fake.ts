// An interaction "database" for tests and local trials: it knows only the pairs a test gives it. Never in
// production (the registry refuses it).
import type { InteractionFinding, InteractionItem, InteractionProvider } from "./types";

export class FakeInteractionProvider implements InteractionProvider {
  readonly name = "fake";
  /** Ingredient name pairs (lower case) and what they lead to. */
  pairs: { a: string; b: string; action: "block" | "review"; message: string }[] = [];
  /** Throw on every check, to test the "unavailable means review" path. */
  failing = false;
  calls = 0;

  async check(items: InteractionItem[]): Promise<InteractionFinding[]> {
    this.calls += 1;
    if (this.failing) throw new Error("Fake interaction provider is down");
    const out: InteractionFinding[] = [];
    for (const p of this.pairs) {
      const withA = items.filter((i) => i.ingredients.some((x) => x.name.toLowerCase() === p.a));
      const withB = items.filter((i) => i.ingredients.some((x) => x.name.toLowerCase() === p.b));
      const pair = withA.flatMap((x) => withB.filter((y) => y.productId !== x.productId).map((y) => [x, y]));
      if (pair.length > 0) {
        out.push({
          action: p.action,
          message: p.message,
          productIds: [...new Set(pair.flat().map((i) => i.productId))],
        });
      }
    }
    return out;
  }
}
