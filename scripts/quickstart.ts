// One command for a fresh clone:
//
//   pnpm quickstart   (`pnpm setup` would run pnpm's own command instead)
//
// Checks Node, checks Postgres is reachable, creates, migrates and seeds the dev database and prepares the
// test one (scripts/db-setup.ts), then offers to create an admin owner and prints a local sign-in link.
// Safe to run again: an existing database that already has products is migrated but NOT seeded unless you
// say so, because seeding writes the seed file's products over edits made in the admin.
//
// Without a terminal (CI, scripts) it asks nothing. Options, each with an environment variable:
//   --yes, -y            answer yes to questions (SETUP_YES=1). Also what a non-interactive run assumes for
//                        creating a new database, never for re-seeding or a remote database.
//   --email <address>    create (or reuse) an owner and print a sign-in link (SETUP_OWNER_EMAIL)
//   --name <name>        the owner's name (SETUP_OWNER_NAME, default "Owner")
//   --no-owner           don't ask about an owner
//   --reseed             seed even if the database already has products (SETUP_RESEED=1)
//   --allow-remote       permit a DATABASE_URL that isn't on this machine (SETUP_ALLOW_REMOTE=1)
//   --base <url>         address the sign-in link points at (default http://localhost:3000)
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { adminUsers, createStoreDb } from "../src/db";
import { ADMIN_LINK_MINUTES, createAdminUser, requestAdminMagicLink } from "../src/lib/auth/admin/service";
import { env } from "../src/lib/security/env";
import { isLocalUrl, nodeVersionOk } from "./lib";

config({ path: [".env.local", ".env"], quiet: true });

const isLocal = isLocalUrl;
const say = (m = "") => console.log(m);
const step = (m: string) => console.log(`\n== ${m}`);

function fail(message: string): never {
  console.error(`\n${message}`);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    yes: { type: "boolean", short: "y" },
    email: { type: "string" },
    name: { type: "string" },
    "no-owner": { type: "boolean" },
    reseed: { type: "boolean" },
    "allow-remote": { type: "boolean" },
    base: { type: "string" },
  },
});
const flag = (name: string) => !["", "0", "false", undefined].includes(process.env[name]);
const yes = Boolean(values.yes) || flag("SETUP_YES");
const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY) && !process.env.CI && !yes;
const ownerEmail = (values.email ?? process.env.SETUP_OWNER_EMAIL ?? "").trim().toLowerCase();
const ownerName = (values.name ?? process.env.SETUP_OWNER_NAME ?? "Owner").trim() || "Owner";
const base = (values.base ?? "http://localhost:3000").replace(/\/+$/, "");

const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
async function ask(question: string, fallback = ""): Promise<string> {
  if (!rl) return fallback;
  return (await rl.question(`${question} `)).trim();
}
async function confirm(question: string, defaultYes: boolean): Promise<boolean> {
  if (!rl) return yes && defaultYes;
  const a = (await ask(`${question} ${defaultYes ? "[Y/n]" : "[y/N]"}`)).toLowerCase();
  return a === "" ? defaultYes : a.startsWith("y");
}

function checkNode() {
  step("Node");
  if (!nodeVersionOk(process.versions.node)) {
    fail(
      `Node ${process.versions.node} is too old. This project needs Node 20.19+ or 22.12+ (see .nvmrc).\n` +
        "With nvm: `nvm install && nvm use`.",
    );
  }
  say(`Node ${process.versions.node}: ok`);
}

async function checkPostgres(url: string) {
  step("Postgres");
  const target = new URL(url);
  target.pathname = "/postgres";
  const sqlc = postgres(target.toString(), { max: 1, connect_timeout: 4, onnotice: () => {} });
  try {
    await sqlc`SELECT 1`;
    say(`Reached Postgres at ${target.host}`);
  } catch (err) {
    const why = err instanceof Error ? err.message || (err as { code?: string }).code : String(err);
    const hint = isLocal(url)
      ? "Start one with `docker compose up -d` (compose.yml in this folder), or install Postgres and start it\n" +
        "(on a Mac: `brew install postgresql@18 && brew services start postgresql@18`), then run this again.\n" +
        "If it is running but refuses you, put the right DATABASE_URL in .env.local."
      : "Check DATABASE_URL, and that the server accepts connections from this machine.";
    fail(`Could not reach Postgres at ${target.host} (${why}).\n${hint}`);
  } finally {
    await sqlc.end({ timeout: 2 });
  }
}

/** Does the shop database already exist and hold products? Null when it isn't there at all. */
async function existingProducts(url: string): Promise<number | null> {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const server = postgres(admin.toString(), { max: 1, connect_timeout: 4, onnotice: () => {} });
  try {
    const found = await server`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (found.length === 0) return null;
  } finally {
    await server.end({ timeout: 2 });
  }
  const shopDb = postgres(url, { max: 1, connect_timeout: 4, onnotice: () => {} });
  try {
    const [t] = await shopDb`SELECT to_regclass('public.products') AS t`;
    if (!t?.t) return 0;
    const [c] = await shopDb`SELECT count(*)::int AS n FROM products`;
    return c?.n ?? 0;
  } finally {
    await shopDb.end({ timeout: 2 });
  }
}

function runDbSetup(seed: boolean) {
  const args = ["db:setup", ...(seed ? [] : ["--no-seed"])];
  const r = spawnSync("pnpm", args, { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) fail("The database setup failed (see above).");
}

async function setUpDatabase(url: string) {
  if (!isLocal(url) && !(values["allow-remote"] || flag("SETUP_ALLOW_REMOTE"))) {
    fail(
      `DATABASE_URL points at ${new URL(url).host}, which is not this machine.\n` +
        "This command is for local setup. For a hosted database follow docs/deploy.md, or pass --allow-remote\n" +
        "if you really do want to migrate and seed that one.",
    );
  }
  const count = await existingProducts(url);
  step("Database");
  let seed = true;
  if (count === null) {
    say("No shop database yet: creating, migrating and seeding it.");
  } else if (count === 0) {
    say("The database exists but is empty: migrating and seeding it.");
  } else {
    say(`The database already has ${count} product(s).`);
    seed = Boolean(values.reseed) || flag("SETUP_RESEED");
    if (!seed) {
      seed = await confirm(
        "Seed again? This writes the seed file's products and prices over edits made to them in the admin.",
        false,
      );
    }
    say(seed ? "Seeding again." : "Migrating only; your products are left as they are.");
  }
  if (!isLocal(url) && count !== null && count > 0 && seed && !interactive) {
    fail("Refusing to re-seed a remote database without a person confirming it.");
  }
  runDbSetup(seed);
}

async function setUpOwner(url: string) {
  if (values["no-owner"]) return;
  step("Admin owner");
  const db = createStoreDb(url, { max: 1 });
  try {
    const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(adminUsers);
    let email = ownerEmail;
    if (!email) {
      if (!interactive) {
        say(
          n > 0
            ? `${n} admin(s) already exist.`
            : "Skipped (pass --email you@example.com to create an owner).",
        );
        return;
      }
      if (n > 0) {
        say(`${n} admin(s) already exist.`);
        if (!(await confirm("Print a sign-in link for one of them?", false))) return;
      } else if (!(await confirm("Create an admin owner now?", true))) {
        say('Skipped. Later: pnpm admin create-owner --email you@example.com --name "Your Name"');
        return;
      }
      email = (await ask("Owner email:")).toLowerCase();
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(`"${email}" is not an email address.`);

    const [existing] = await db
      .select({ id: adminUsers.id })
      .from(adminUsers)
      .where(sql`lower(${adminUsers.email}) = ${email}`);
    if (existing) {
      say(`${email} is already an admin.`);
    } else {
      const name =
        values.name || process.env.SETUP_OWNER_NAME || (await ask("Owner name:", ownerName)) || ownerName;
      await createAdminUser(db, { email, name, role: "owner" }, { type: "cli" });
      say(`Created owner ${email}.`);
    }
    const issued = await requestAdminMagicLink(db, email);
    if (!issued) fail(`${email} is not an active admin.`);
    say(
      `\nOne-time sign-in link (expires in ${ADMIN_LINK_MINUTES} minutes, then asks for an authenticator code):`,
    );
    say(`${base}/admin/sign-in/verify?token=${encodeURIComponent(issued.token)}`);
    say(
      `\nNo authenticator app handy? \`pnpm admin dev-login --email ${email}\` signs you straight in (local only).`,
    );
  } finally {
    await db.$client.end();
  }
}

async function main() {
  say("Yifshop setup");
  checkNode();
  const url = env.databaseUrl();
  await checkPostgres(url);
  await setUpDatabase(url);
  await setUpOwner(url);
  step("Done");
  say("Start the shop:  pnpm dev   (http://localhost:3000)");
  say("Check your work: pnpm check");
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => rl?.close());
