// Long IN (...) lists are split so a large catalogue stays under Postgres's limit on parameters per query.
import { describe, expect, it } from "vitest";
import { inBatches, selectInBatches } from "@/lib/db/batches";

describe("inBatches", () => {
  it("splits in order and keeps every value", () => {
    expect(inBatches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(inBatches([], 2)).toEqual([]);
    expect(inBatches(Array.from({ length: 12_001 }, (_, i) => i)).map((b) => b.length)).toEqual([
      5000, 5000, 2001,
    ]);
  });

  it("runs the query once per batch and joins the rows", async () => {
    const seen: number[][] = [];
    const rows = await selectInBatches([1, 2, 3], async (b) => (seen.push(b), b.map((n) => n * 10)), 2);
    expect(seen).toEqual([[1, 2], [3]]);
    expect(rows).toEqual([10, 20, 30]);
  });
});
