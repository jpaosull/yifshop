// The returns page's list of what can't be returned, from the products the shop has live right now
// (src/lib/returns/rules.ts). Read per request inside a Suspense boundary, so the rest of the page stays a
// static shell; nothing is shown when every live product follows the ordinary policy.
import { and, eq, ne } from "drizzle-orm";
import { connection } from "next/server";
import { products } from "@/db";
import { getDb } from "@/lib/db";
import type { ReturnRule } from "@/lib/returns/rules";
import { H2, List, P } from "./LegalPage";

const KINDS: Record<Exclude<ReturnRule, "standard">, string> = {
  perishable: "Perishable goods, such as fresh food, that go off quickly.",
  personalised: "Items made to your design or personalised for you.",
  hygiene:
    "Sealed items that can't be returned for health or hygiene reasons once you have opened them (they can if still sealed).",
  custom: "A few other items, for the reason given on their page.",
};

export async function NonReturnableNote() {
  await connection();
  const rows = await getDb()
    .selectDistinct({ rule: products.returnRule })
    .from(products)
    .where(and(eq(products.status, "live"), ne(products.returnRule, "standard")));
  const rules = rows.map((r) => r.rule).filter((r): r is Exclude<ReturnRule, "standard"> => r !== "standard");
  if (rules.length === 0) return null;
  const order = Object.keys(KINDS) as (keyof typeof KINDS)[];
  return (
    <>
      <H2>Items marked as not returnable</H2>
      <P>
        Some of our products can&apos;t be returned for a change of mind. Each one says so on its page, in
        your cart and at checkout before you pay:
      </P>
      <List>
        {order
          .filter((k) => rules.includes(k))
          .map((k) => (
            <li key={k}>{KINDS[k]}</li>
          ))}
      </List>
      <P>This doesn&apos;t affect your rights if an item is faulty or not as described.</P>
    </>
  );
}
