// What the checkout form posts about how and when the order arrives: delivery or collection (and the point),
// the date and the time slot. Only ids and a date: the server decides whether each is allowed
// (prepareCheckout, src/lib/scheduling, src/lib/collection).
import { z } from "zod";

export type FulfilmentChoice = {
  method: "delivery" | "collection";
  collectionPoint?: string;
  dueDate?: string;
  dueSlot?: string;
};

const zId = z.uuid();
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** One field, or undefined when it is missing or malformed (prepareCheckout then asks for it if needed). */
function pick(v: unknown, schema: z.ZodType<string>): string | undefined {
  if (typeof v !== "string") return undefined;
  const r = schema.safeParse(v.trim());
  return r.success ? r.data : undefined;
}

/** The choice from a posted checkout form (fields fulfilment, collectionPoint, dueDate, dueSlot). */
export function fulfilmentChoiceFromForm(raw: Record<string, unknown>): FulfilmentChoice {
  return {
    method: raw.fulfilment === "collection" ? "collection" : "delivery",
    collectionPoint: pick(raw.collectionPoint, zId),
    dueDate: pick(raw.dueDate, zDate),
    dueSlot: pick(raw.dueSlot, zId),
  };
}
