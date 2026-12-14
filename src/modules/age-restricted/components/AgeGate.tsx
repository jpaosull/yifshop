import "server-only";
// The entry age gate for a market that sells age-restricted products (src/modules/age-restricted/rules.ts
// ageGateAge). Rendered inside a Suspense boundary by the market layout: it reads the visitor's cookie, so
// the rest of the page can stay a static shell.
import { cookies } from "next/headers";
import type { Market } from "@/lib/markets";
import { AGE_GATE_COOKIE, ageGatePassed } from "@/modules/age-restricted/gate";
import { ageGateAge } from "@/modules/age-restricted/rules";
import { AgeGateDialog } from "./AgeGateDialog";

export async function AgeGate({ market }: { market: Market }) {
  const age = ageGateAge(market);
  if (!age) return null;
  const store = await cookies();
  if (ageGatePassed(store.get(AGE_GATE_COOKIE)?.value, age)) return null;
  return <AgeGateDialog market={market.code} age={age} />;
}
