// Shared helpers for the admin back-office tests (the test database, see support/global-setup.ts).

import { and, desc, eq } from "drizzle-orm";
import type { z } from "zod";
import { auditLog } from "@/db";
import type { MutationFn } from "@/lib/admin-data/action";
import { type MutationSpec, runAdminMutation } from "@/lib/auth/admin/mutations";
import type { AdminRole } from "@/lib/auth/admin/roles";
import { type AdminIdentity, createAdminUser } from "@/lib/auth/admin/service";
import { createProduct, createProductSpec, saveVariant, saveVariantSpec } from "@/lib/catalog/admin";
import { testDb, uid } from "../support/db";

export const db = testDb();

export async function newAdmin(role: AdminRole): Promise<AdminIdentity> {
  return createAdminUser(
    db,
    { email: `${role}_${uid()}@example.test`, name: `Test ${role}`, role },
    { type: "cli" },
  );
}

/** Run a mutation as an admin, the same way the server action does. */
export function run<S extends z.ZodType, R>(
  admin: AdminIdentity,
  spec: MutationSpec<S>,
  fn: MutationFn<S, R>,
  input: Record<string, string | string[]>,
): Promise<R> {
  return runAdminMutation(db, admin, spec, input, fn, { ip: "203.0.113.9", userAgent: "vitest" });
}

/** Latest audit rows for an action on a target. */
export async function auditRows(action: string, targetId: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, action), eq(auditLog.targetId, targetId)))
    .orderBy(desc(auditLog.id));
}

/** A fresh draft product with one variant, so tests never touch the seeded catalogue. */
export async function newProduct(owner: AdminIdentity) {
  const slug = `t-${uid()}`;
  const product = await run(owner, createProductSpec, createProduct, {
    slug,
    title: `Test ${slug}`,
    category: "general",
  });
  const variant = await run(owner, saveVariantSpec, saveVariant, {
    productId: product.id,
    id: "",
    sku: `SKU-${uid()}`,
    title: "A3",
    position: "1",
    active: "on",
  });
  return { productId: product.id, variantId: variant.id, slug };
}
