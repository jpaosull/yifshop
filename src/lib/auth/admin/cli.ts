// Admin bootstrap CLI. Run from the project folder:
//
//   pnpm admin create-owner --email you@example.com --name "Your Name"
//   pnpm admin create --email staff@example.com --name "Name" --role staff|support|pharmacist
//   pnpm admin reset-totp --email someone@example.com
//   pnpm admin sign-in-link --email you@example.com [--base https://your-shop.example]
//   pnpm admin dev-login --email you@example.com [--name "Your Name"] [--base http://localhost:3001]   (local only)
//
// sign-in-link prints a one-time sign-in link instead of emailing it (for when email isn't set up yet).
// The link is a credential: it works once, for 15 minutes, and still needs the TOTP second factor.
//
// dev-login opens a signed-in admin session without the email link or an authenticator app, and prints a link
// (/admin/sign-in/dev) that sets its cookie in the browser. It refuses unless this is development against a database on this machine.
//
// The new admin signs in at /admin/sign-in with an email link and must set up TOTP on first sign-in.
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { adminUsers, createStoreDb } from "@/db";
import { env } from "@/lib/security/env";
import { assertLocalDevelopmentHere, devLogin } from "./dev-login";
import { ADMIN_LINK_MINUTES, createAdminUser, requestAdminMagicLink, resetAdminTotp } from "./service";

// .env.local first (it wins), then .env: the same files Next.js reads.
config({ path: [".env.local", ".env"], quiet: true });

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      email: { type: "string" },
      name: { type: "string" },
      role: { type: "string" },
      base: { type: "string" },
    },
  });
  if (command === "dev-login") assertLocalDevelopmentHere(); // before any connection is opened
  const db = createStoreDb(env.databaseUrl(), { max: 1 });
  try {
    const email = z.email().parse(values.email?.trim().toLowerCase());
    if (command === "create-owner" || command === "create") {
      const role =
        command === "create-owner"
          ? "owner"
          : z.enum(["owner", "staff", "support", "pharmacist"]).parse(values.role);
      const name = z.string().min(1).parse(values.name);
      if (command === "create-owner") {
        const [{ n } = { n: 0 }] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(adminUsers)
          .where(eq(adminUsers.role, "owner"));
        if (n > 0) console.warn(`Note: ${n} owner(s) already exist; adding another.`);
      }
      const admin = await createAdminUser(db, { email, name, role }, { type: "cli" });
      console.log(`Created ${admin.role} ${admin.email} (${admin.id}). Sign in at /admin/sign-in.`);
    } else if (command === "reset-totp") {
      const [u] = await db
        .select({ id: adminUsers.id })
        .from(adminUsers)
        .where(sql`lower(${adminUsers.email}) = ${email}`);
      if (!u) throw new Error(`No admin with email ${email}`);
      await resetAdminTotp(db, u.id, { type: "cli" });
      console.log(`TOTP reset for ${email}. They will enrol again at next sign-in.`);
    } else if (command === "sign-in-link") {
      const base = z
        .url()
        .parse(values.base ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000")
        .replace(/\/+$/, "");
      const issued = await requestAdminMagicLink(db, email);
      if (!issued) throw new Error(`No active admin with email ${email}`);
      console.log(
        `One-time link for ${email} (expires in ${ADMIN_LINK_MINUTES} minutes):\n${base}/admin/sign-in/verify?token=${encodeURIComponent(issued.token)}`,
      );
    } else if (command === "dev-login") {
      const base = z
        .url()
        .parse(values.base ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000")
        .replace(/\/+$/, "");
      const login = await devLogin(db, { email, name: values.name });
      if (login.created) console.log(`Created owner ${login.email}.`);
      const maxAge = Math.max(60, Math.floor((login.expiresAt.getTime() - Date.now()) / 1000));
      console.log(
        [
          `Signed in as ${login.email} (local only; this session lasts until ${login.expiresAt.toLocaleTimeString()}).`,
          "",
          "Open this link in your browser to go straight to the admin (it works on this machine only):",
          "",
          `${base}/admin/sign-in/dev?token=${encodeURIComponent(login.sessionToken)}`,
          "",
          `Or open ${base}/admin, paste this into the browser's developer console on that page and reload:`,
          "",
          `document.cookie = "${login.cookieName}=${login.sessionToken}; path=/; max-age=${maxAge}; samesite=strict";`,
          "",
        ].join("\n"),
      );
      if (login.newTotp) {
        console.log(
          `An authenticator was set up for this admin. To use the real sign-in later, add this key to an authenticator app:\n${login.newTotp.secret}\n(or open ${login.newTotp.uri})`,
        );
      }
    } else {
      console.error(
        "Usage: admin <create-owner|create|reset-totp|sign-in-link|dev-login> --email <email> [--name <name>] [--role <role>]",
      );
      process.exitCode = 1;
    }
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
