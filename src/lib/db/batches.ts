// Postgres takes at most 65,535 parameters in one statement, so a query with `IN (...)` over every product
// or variant fails on a large catalogue. Split the list and run the query once per batch.

/** How many values one `IN (...)` list holds; well under the limit, leaving room for the query's others. */
export const IN_LIST_BATCH = 5000;

/** The values in batches of at most `size`, in order. */
export function inBatches<T>(values: readonly T[], size = IN_LIST_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

/** Runs `query` once per batch of `values` and joins the rows, in batch order. */
export async function selectInBatches<T, R>(
  values: readonly T[],
  query: (batch: T[]) => Promise<R[]>,
  size = IN_LIST_BATCH,
): Promise<R[]> {
  const out: R[] = [];
  for (const batch of inBatches(values, size)) out.push(...(await query(batch)));
  return out;
}
