// Dev helper used for manual checks: creates a throwaway owner in the dev DB and prints an active admin
// session token (bypasses email + TOTP by driving the service directly). Never runs in production.
import { createStoreDb } from "@/db";
import {
  beginTotpEnrolment,
  completeSecondFactor,
  consumeAdminMagicLink,
  createAdminUser,
  requestAdminMagicLink,
} from "@/lib/auth/admin/service";
import { totpAt, totpStep } from "@/lib/auth/admin/totp";
import { env } from "@/lib/security/env";

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("dev only");
  const db = createStoreDb(env.databaseUrl(), { max: 1 });
  const email = `dev-${Date.now()}@example.test`;
  await createAdminUser(db, { email, name: "Dev", role: "owner" }, { type: "cli" });
  const link = await requestAdminMagicLink(db, email);
  const pending = await consumeAdminMagicLink(db, link!.token);
  const enrol = await beginTotpEnrolment(db, pending!.sessionToken);
  const res = await completeSecondFactor(
    db,
    pending!.sessionToken,
    totpAt(enrol!.secret, totpStep(Date.now())),
  );
  console.log(JSON.stringify({ pending: pending!.sessionToken, active: res.ok ? res.sessionToken : null }));
  await db.$client.end();
}

void main();
