// The owner's answers about tax, saved from the admin's Tax page. Each is an audited admin mutation (role
// check, zod, change and audit row in one transaction): src/lib/auth/admin/mutations.ts.
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { type StoreExecutor, type StoreTx, taxRateOverrides, taxRegistrations } from "@/db";
import { percentToBp, UserError, zCountry, zOptIsoDate, zOptText } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { isEuCountry } from "@/lib/markets";
import { TAX_CLASS_KEYS } from "./classes";
import { hasRates } from "./rates";

type Ctx<S extends z.ZodType> = { tx: StoreTx; input: z.output<S> };

export async function listTaxRegistrations(db: StoreExecutor) {
  return db.select().from(taxRegistrations).orderBy(asc(taxRegistrations.jurisdiction));
}

export async function listRateOverrides(db: StoreExecutor) {
  return db
    .select()
    .from(taxRateOverrides)
    .orderBy(asc(taxRateOverrides.country), asc(taxRateOverrides.taxClass));
}

/** A tax number as typed, tidied for printing: no spaces, dots or dashes, upper case. */
export function tidyTaxNumber(raw: string): string {
  return raw.replace(/[\s.-]/g, "").toUpperCase();
}

/**
 * Answer "are you registered for tax here?" for one place: a country, or EU for the One Stop Shop.
 * `answer` "clear" takes the answer back (the question is unanswered again).
 */
export const answerRegistrationSpec = {
  action: "tax.registration.answer",
  permission: "tax:write",
  input: z
    .object({
      /** A country code, or EU for the One Stop Shop. */
      jurisdiction: zCountry,
      answer: z.enum(["registered", "not_registered", "clear"]),
      number: zOptText(40),
      /** The first day the registration applies. Empty: it already does. */
      startsOn: zOptIsoDate,
    })
    .refine((v) => v.jurisdiction === "EU" || isEuCountry(v.jurisdiction) || hasRates(v.jurisdiction), {
      message: "The shop has no tax rules for that country yet",
      path: ["jurisdiction"],
    })
    .refine(
      // The One Stop Shop uses the home VAT number, so it needs none of its own.
      (v) =>
        v.answer !== "registered" || v.jurisdiction === "EU" || tidyTaxNumber(v.number ?? "").length >= 4,
      { message: "Enter the tax number you were given", path: ["number"] },
    )
    .refine((v) => !v.number || /^[A-Z0-9]{4,20}$/.test(tidyTaxNumber(v.number)), {
      message: "A tax number is 4 to 20 letters and digits",
      path: ["number"],
    }),
} satisfies MutationSpec<z.ZodType>;

export async function answerRegistration({
  tx,
  input,
}: Ctx<typeof answerRegistrationSpec.input>): Promise<MutationOutcome<void>> {
  const where = eq(taxRegistrations.jurisdiction, input.jurisdiction);
  const [row] = await tx.select().from(taxRegistrations).where(where).for("update");
  const before = row ? { status: row.status, number: row.number, startsOn: row.startsOn } : null;
  const target = { type: "tax_registration", id: input.jurisdiction };
  if (input.answer === "clear") {
    await tx.delete(taxRegistrations).where(where);
    return { target, before, after: null, result: undefined };
  }
  const registered = input.answer === "registered";
  const after = {
    status: input.answer,
    number: registered && input.number ? tidyTaxNumber(input.number) : null,
    startsOn: registered ? (input.startsOn ?? null) : null,
  };
  await tx
    .insert(taxRegistrations)
    .values({ jurisdiction: input.jurisdiction, ...after })
    .onConflictDoUpdate({ target: taxRegistrations.jurisdiction, set: { ...after, updatedAt: new Date() } });
  return { target, before, after, result: undefined };
}

/** The kinds of goods an accountant's rate can be given for ("No VAT on this" is always 0%). */
const OVERRIDABLE = TAX_CLASS_KEYS.filter((k) => k !== "zero") as [string, ...string[]];

/** A rate from the shop's accountant for one kind of goods in one country. It wins over the built-in rate. */
export const saveRateOverrideSpec = {
  action: "tax.rate.save",
  permission: "tax:write",
  input: z
    .object({
      country: zCountry,
      taxClass: z.enum(OVERRIDABLE),
      /** A percentage as typed: "7", "13.5". */
      rate: z
        .string()
        .trim()
        .transform((v) => v.replace(/%$/, "").trim())
        .refine((v) => {
          const bp = percentToBp(v);
          return bp !== null && bp <= 5000;
        }, "A percentage from 0 to 50, such as 7 or 13.5"),
      note: zOptText(200),
    })
    .refine((v) => hasRates(v.country), {
      message: "The shop has no tax rules for that country yet",
      path: ["country"],
    }),
} satisfies MutationSpec<z.ZodType>;

export async function saveRateOverride({
  tx,
  input,
}: Ctx<typeof saveRateOverrideSpec.input>): Promise<MutationOutcome<void>> {
  const rateBp = percentToBp(input.rate);
  if (rateBp === null) throw new UserError("That isn't a percentage");
  const key = and(eq(taxRateOverrides.country, input.country), eq(taxRateOverrides.taxClass, input.taxClass));
  const [row] = await tx.select().from(taxRateOverrides).where(key).for("update");
  const after = { rateBp, note: input.note ?? "" };
  await tx
    .insert(taxRateOverrides)
    .values({ country: input.country, taxClass: input.taxClass, ...after })
    .onConflictDoUpdate({
      target: [taxRateOverrides.country, taxRateOverrides.taxClass],
      set: { ...after, updatedAt: new Date() },
    });
  return {
    target: { type: "tax_rate", id: `${input.country}:${input.taxClass}` },
    before: row ? { rateBp: row.rateBp, note: row.note } : null,
    after,
    result: undefined,
  };
}

/** Go back to the built-in rate. */
export const removeRateOverrideSpec = {
  action: "tax.rate.remove",
  permission: "tax:write",
  input: z.object({ country: zCountry, taxClass: z.enum(OVERRIDABLE) }),
} satisfies MutationSpec<z.ZodType>;

export async function removeRateOverride({
  tx,
  input,
}: Ctx<typeof removeRateOverrideSpec.input>): Promise<MutationOutcome<void>> {
  const key = and(eq(taxRateOverrides.country, input.country), eq(taxRateOverrides.taxClass, input.taxClass));
  const [row] = await tx.delete(taxRateOverrides).where(key).returning();
  if (!row) throw new UserError("That rate has already been removed");
  return {
    target: { type: "tax_rate", id: `${input.country}:${input.taxClass}` },
    before: { rateBp: row.rateBp, note: row.note },
    after: null,
    result: undefined,
  };
}
