// The owner's tax answers (src/lib/tax/admin.ts). They are shop-wide rows, and tests share one database, so
// every test here runs inside a transaction that is rolled back: nothing it saves is seen by another test.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { auditLog, type StoreDb, type StoreTx } from "@/db";
import type { MutationFn } from "@/lib/admin-data/action";
import { ForbiddenError, type MutationSpec, runAdminMutation } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { checkoutAvailability } from "@/lib/checkout/config";
import { getTaxCalculator } from "@/lib/tax";
import {
  answerRegistration,
  answerRegistrationSpec,
  listRateOverrides,
  removeRateOverride,
  removeRateOverrideSpec,
  saveRateOverride,
  saveRateOverrideSpec,
} from "@/lib/tax/admin";
import { loadTaxContext } from "@/lib/tax/context";
import { taxLaunchFindings } from "@/lib/tax/launch";
import { answerFor } from "@/lib/tax/position";
import { db, newAdmin } from "./helpers";

class Rollback extends Error {}

/** Run `fn` in a transaction and throw its work away. */
async function rolledBack(fn: (tx: StoreTx) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
}

/** Run a mutation as an admin inside the test's transaction. */
function run<S extends z.ZodType, R>(
  tx: StoreTx,
  admin: AdminIdentity,
  spec: MutationSpec<S>,
  fn: MutationFn<S, R>,
  input: Record<string, string>,
): Promise<R> {
  return runAdminMutation(tx as unknown as StoreDb, admin, spec, input, fn, { ip: "203.0.113.9" });
}

afterEach(() => vi.unstubAllEnvs());

describe("tax answers in the admin", () => {
  it("saves the home answer, tidies the number, audits it, and the shop charges accordingly", async () => {
    const owner = await newAdmin("owner");
    await rolledBack(async (tx) => {
      expect(answerFor(await loadTaxContext(tx), "IE").answer).toBe("unknown");

      await run(tx, owner, answerRegistrationSpec, answerRegistration, {
        jurisdiction: "ie",
        answer: "registered",
        number: "ie 1234567 x",
      });
      const registered = await loadTaxContext(tx);
      expect(answerFor(registered, "IE")).toEqual({ answer: "registered", number: "IE1234567X" });
      const [audit] = await tx.select().from(auditLog).where(eq(auditLog.action, "tax.registration.answer"));
      expect(audit).toMatchObject({ targetType: "tax_registration", targetId: "IE" });

      await run(tx, owner, answerRegistrationSpec, answerRegistration, {
        jurisdiction: "IE",
        answer: "not_registered",
      });
      const context = await loadTaxContext(tx);
      expect(answerFor(context, "IE")).toEqual({ answer: "not_registered", number: null });
      const r = await getTaxCalculator("IE").calculate({
        market: "IE",
        country: "IE",
        currency: "EUR",
        lines: [{ id: "a", amountMinor: 3900, taxClass: "standard" }],
        context,
      });
      expect(r).toMatchObject({ scheme: "not_registered", totalTaxMinor: 0 });

      // Taking the answer back leaves the question open again.
      await run(tx, owner, answerRegistrationSpec, answerRegistration, {
        jurisdiction: "IE",
        answer: "clear",
      });
      expect(answerFor(await loadTaxContext(tx), "IE").answer).toBe("unknown");
    });
    // Nothing was kept.
    expect(answerFor(await loadTaxContext(db), "IE").answer).toBe("unknown");
  });

  it("needs a tax number to say yes (except for the One Stop Shop), and only the owner may answer", async () => {
    const owner = await newAdmin("owner");
    const staff = await newAdmin("staff");
    await rolledBack(async (tx) => {
      await expect(
        run(tx, owner, answerRegistrationSpec, answerRegistration, {
          jurisdiction: "IE",
          answer: "registered",
        }),
      ).rejects.toThrow();
      await expect(
        run(tx, owner, answerRegistrationSpec, answerRegistration, {
          jurisdiction: "IE",
          answer: "registered",
          number: "not a number!",
        }),
      ).rejects.toThrow();
      await expect(
        run(tx, owner, answerRegistrationSpec, answerRegistration, {
          jurisdiction: "ZZ",
          answer: "not_registered",
        }),
      ).rejects.toThrow();
      await expect(
        run(tx, staff, answerRegistrationSpec, answerRegistration, {
          jurisdiction: "IE",
          answer: "not_registered",
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);

      await run(tx, owner, answerRegistrationSpec, answerRegistration, {
        jurisdiction: "EU",
        answer: "registered",
        startsOn: "2099-01-01",
      });
      // Entered ahead of time: it doesn't apply until its first day.
      expect(answerFor(await loadTaxContext(tx), "EU").answer).toBe("not_registered");
      expect(answerFor(await loadTaxContext(tx, new Date("2099-01-02T12:00:00Z")), "EU").answer).toBe(
        "registered",
      );
    });
  });

  it("opens the UK only when the owner says the business is registered there", async () => {
    const owner = await newAdmin("owner");
    vi.stubEnv("CHECKOUT_ENABLED", "true");
    vi.stubEnv("UK_VAT_REGISTERED", "false");
    await rolledBack(async (tx) => {
      expect(await checkoutAvailability(tx, "uk")).toMatchObject({ open: false, reason: "uk_vat_pending" });
      await run(tx, owner, answerRegistrationSpec, answerRegistration, {
        jurisdiction: "GB",
        answer: "registered",
        number: "GB123456789",
      });
      expect(await checkoutAvailability(tx, "uk")).toMatchObject({ open: true });

      // The owner's answer wins over the older server settings.
      vi.stubEnv("UK_VAT_REGISTERED", "true");
      vi.stubEnv("UK_VAT_NUMBER", "GB123456789");
      await run(tx, owner, answerRegistrationSpec, answerRegistration, {
        jurisdiction: "GB",
        answer: "not_registered",
      });
      expect(await checkoutAvailability(tx, "uk")).toMatchObject({ open: false, reason: "uk_vat_pending" });
    });
  });

  it("keeps a rate from the accountant, uses it, and goes back to the built-in rate when removed", async () => {
    const owner = await newAdmin("owner");
    await rolledBack(async (tx) => {
      await run(tx, owner, saveRateOverrideSpec, saveRateOverride, {
        country: "it",
        taxClass: "food",
        rate: "4%",
        note: "Mary at Smith & Co",
      });
      await run(tx, owner, saveRateOverrideSpec, saveRateOverride, {
        country: "IT",
        taxClass: "food",
        rate: "10",
      });
      expect(await listRateOverrides(tx)).toMatchObject([{ country: "IT", taxClass: "food", rateBp: 1000 }]);

      const context = await loadTaxContext(tx);
      const r = await getTaxCalculator("EU").calculate({
        market: "EU",
        country: "IT",
        currency: "EUR",
        lines: [{ id: "a", amountMinor: 1100, taxClass: "food" }],
        context: {
          ...context,
          registrations: [{ jurisdiction: "EU", status: "registered", number: null, startsOn: null }],
        },
      });
      expect(r.lines[0]).toMatchObject({ rateBp: 1000, taxMinor: 100, rateSource: "accountant" });

      for (const bad of ["51", "-1", "seven", ""]) {
        await expect(
          run(tx, owner, saveRateOverrideSpec, saveRateOverride, {
            country: "IT",
            taxClass: "food",
            rate: bad,
          }),
        ).rejects.toThrow();
      }
      await expect(
        run(tx, owner, saveRateOverrideSpec, saveRateOverride, {
          country: "IT",
          taxClass: "zero",
          rate: "5",
        }),
      ).rejects.toThrow();

      await run(tx, owner, removeRateOverrideSpec, removeRateOverride, { country: "IT", taxClass: "food" });
      expect(await listRateOverrides(tx)).toEqual([]);
    });
  });

  it("the launch check fails until the home question is answered", async () => {
    const owner = await newAdmin("owner");
    await rolledBack(async (tx) => {
      const before = await taxLaunchFindings(tx);
      expect(before.some((f) => f.level === "fail" && /registered for VAT in Ireland/.test(f.what))).toBe(
        true,
      );
      await run(tx, owner, answerRegistrationSpec, answerRegistration, {
        jurisdiction: "IE",
        answer: "registered",
        number: "IE1234567X",
      });
      const after = await taxLaunchFindings(tx);
      expect(after.some((f) => /registered for VAT in Ireland/.test(f.what))).toBe(false);
    });
  });
});
