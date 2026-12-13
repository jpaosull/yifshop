// Changes and their audit rows land together: if the audit write fails, the change rolls back.

import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { customers } from "@/db";
import { deleteAccount } from "@/lib/db/account";
import { makeCustomer, testDb } from "./support/db";

const h = vi.hoisted(() => ({ failAudit: false }));
vi.mock("@/lib/audit", async (orig) => {
  const real = await orig<typeof import("@/lib/audit")>();
  return {
    ...real,
    writeAudit: async (...args: Parameters<typeof real.writeAudit>) => {
      if (h.failAudit) throw new Error("audit down");
      return real.writeAudit(...args);
    },
  };
});

const db = testDb();

describe("deleteAccount", () => {
  it("keeps the account when its audit row can't be written", async () => {
    const c = await makeCustomer(db, "atomic");
    h.failAudit = true;
    await expect(deleteAccount(db, c.id)).rejects.toThrow("audit down");
    h.failAudit = false;
    expect(await db.select().from(customers).where(eq(customers.id, c.id))).toHaveLength(1);
    await deleteAccount(db, c.id);
    expect(await db.select().from(customers).where(eq(customers.id, c.id))).toHaveLength(0);
  });
});
