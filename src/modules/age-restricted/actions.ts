"use server";
// The entry age gate's answer. Only "yes" is stored (a cookie with the age confirmed); "no" goes to a polite
// page and stores nothing, so the question is asked again next time.
import { cookies } from "next/headers";
import { z } from "zod";
import { getMarket } from "@/lib/markets";
import { env } from "@/lib/security/env";
import { AGE_GATE_COOKIE, AGE_GATE_DAYS } from "./gate";
import { ageGateAge } from "./rules";

const schema = z.object({ market: z.string().max(4) });

export async function confirmAgeAction(input: z.input<typeof schema>): Promise<{ ok: boolean }> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false };
  const market = getMarket(parsed.data.market);
  const age = market ? ageGateAge(market) : null;
  if (!age) return { ok: false };
  const store = await cookies();
  // Keep the highest age confirmed: a visitor who said 21 for the US needn't answer again for Ireland.
  const had = Number(store.get(AGE_GATE_COOKIE)?.value ?? 0);
  store.set(AGE_GATE_COOKIE, String(Math.max(age, Number.isFinite(had) ? had : 0)), {
    httpOnly: true,
    secure: env.isProd(),
    sameSite: "lax",
    path: "/",
    maxAge: AGE_GATE_DAYS * 86_400,
  });
  return { ok: true };
}
