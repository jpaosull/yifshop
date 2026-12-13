// First-run setup: how a fresh deployment gets its first owner without a terminal.
//
// While no admin account exists, /admin/sign-in and every admin page send the visitor to /admin/setup.
// There they give a name and an email address; this module creates that admin as an owner and issues a
// normal sign-in link (sent by email, printed to the terminal locally). From there it is the ordinary
// sign-in: the link, then authenticator enrolment, then an active owner session.
//
// Lock-down (the approach is adapted from SignuDoc's first-run setup, MIT licensed, (c) 2026 Nyllon Software,
// https://github.com/NYLLON-SOFTWARE/SignuDoc):
//   - SETUP_TOKEN, when set, must be given, compared in constant time.
//   - Without it, the first visitor to finish wins: the owner is created under a transaction-scoped
//     advisory lock that re-checks that no admin exists, so two visitors racing can't both become owner.
//   - Once any admin exists, setup is over for good: the page 404s and this refuses.
//   - Every attempt is in the audit log (admin.setup, admin.setup_refused); the page action is rate limited.
//
// No Next.js imports, so it is tested directly against a database.
import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { adminUsers, type StoreDb, type StoreExecutor } from "@/db";
import { writeAudit } from "@/lib/audit";
import { type AdminIdentity, createAdminUser, type RequestMeta, requestAdminMagicLink } from "./service";

/** Held for the setup transaction. Any fixed number works; it only has to be the same everywhere. */
const SETUP_LOCK_ID = 4_771_032_519;

// Remembers databases known to have an admin. Admins are disabled, never deleted, so "set up" never goes
// back, and the guard on every signed-out admin request then costs nothing after the first check.
const setUp = new WeakSet<object>();

/** True once any admin account (of any role or status) exists. */
export async function adminExists(db: StoreExecutor): Promise<boolean> {
  if (setUp.has(db)) return true;
  const [row] = await db.select({ id: adminUsers.id }).from(adminUsers).limit(1);
  if (row) setUp.add(db);
  return row !== undefined;
}

/**
 * Constant-time comparison of a setup token with the configured one. Both are hashed first so the
 * comparison has equal lengths and says nothing about the real token's length.
 */
export function setupTokenMatches(provided: string | null | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = createHash("sha256").update(provided.trim()).digest();
  const b = createHash("sha256").update(expected.trim()).digest();
  return timingSafeEqual(a, b);
}

export type FirstOwnerResult =
  { ok: true; admin: AdminIdentity } | { ok: false; reason: "already_set_up" | "bad_token" };

/**
 * Create the first owner and hand a sign-in link for them to `deliverLink` (which emails it). All in one
 * transaction: if the email can't be sent, no owner is created and setup can be tried again.
 */
export async function createFirstOwner(
  db: StoreDb,
  input: { email: string; name: string; token?: string | null },
  opts: {
    /** SETUP_TOKEN, or null when none is configured. */
    setupToken: string | null;
    deliverLink: (link: { token: string; expiresAt: Date }) => Promise<void>;
    meta?: RequestMeta;
  },
): Promise<FirstOwnerResult> {
  const meta = opts.meta ?? {};
  const refuse = async (reason: "already_set_up" | "bad_token"): Promise<FirstOwnerResult> => {
    await writeAudit(db, {
      actor: { type: "system", id: "setup" },
      action: "admin.setup_refused",
      after: { reason, tokenRequired: opts.setupToken !== null },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return { ok: false, reason };
  };

  if (await adminExists(db)) return refuse("already_set_up");
  if (opts.setupToken !== null && !setupTokenMatches(input.token, opts.setupToken))
    return refuse("bad_token");

  const created = await db.transaction(async (tx) => {
    // Serialise setup attempts, then look again: whoever got here second sees the first one's owner.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETUP_LOCK_ID}::bigint)`);
    const [existing] = await tx.select({ id: adminUsers.id }).from(adminUsers).limit(1);
    if (existing) return null;

    const admin = await createAdminUser(
      tx,
      { email: input.email, name: input.name, role: "owner" },
      { type: "system", id: "setup" },
    );
    await writeAudit(tx, {
      actor: { type: "system", id: "setup" },
      action: "admin.setup",
      target: { type: "admin_user", id: admin.id },
      after: {
        email: admin.email,
        name: admin.name,
        role: admin.role,
        tokenRequired: opts.setupToken !== null,
      },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    const link = await requestAdminMagicLink(tx, admin.email, meta);
    if (!link) throw new Error("The new owner could not be given a sign-in link");
    await opts.deliverLink({ token: link.token, expiresAt: link.expiresAt });
    return admin;
  });

  if (!created) return refuse("already_set_up");
  setUp.add(db);
  return { ok: true, admin: created };
}
