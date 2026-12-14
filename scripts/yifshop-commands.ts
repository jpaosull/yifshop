// The command table behind `pnpm yifshop`: what each command is, which package.json script it runs, and the
// help text. Pure data and string building, no side effects on import, so a test can check it.
// scripts/yifshop.ts is the runner.

export type Group = "Setup" | "Database" | "Products" | "Admin" | "Jobs" | "Launch" | "Docs";

export const GROUPS: Group[] = ["Setup", "Database", "Products", "Admin", "Jobs", "Launch", "Docs"];

export type Command = {
  /** What you type after `pnpm yifshop`. Matches the package.json script it runs. */
  name: string;
  group: Group;
  /** The package.json script this runs (via `pnpm run <script> <args>`); arguments pass through unchanged. */
  script: string;
  /** One line for the list. */
  summary: string;
  usage: string;
  /** A few lines of detail for `<command> --help`. */
  details: string[];
  example: string;
};

export const COMMANDS: Command[] = [
  {
    name: "quickstart",
    group: "Setup",
    script: "quickstart",
    summary: "Set up a fresh copy: database, test database, first admin",
    usage: "pnpm yifshop quickstart [--yes] [--email <address>] [--name <name>] [--no-owner] [--reseed]",
    details: [
      "Checks Node and Postgres, creates, migrates and seeds the local database, prepares the test one,",
      "then offers to create an admin owner and prints a local sign-in link. Safe to run again.",
      "  --yes, -y           answer yes to questions",
      "  --email <address>   create (or reuse) an owner and print a sign-in link",
      "  --name <name>       the owner's name (default Owner)",
      "  --no-owner          don't ask about an owner",
      "  --reseed            seed even if the database already has products",
      "  --allow-remote      permit a DATABASE_URL that isn't on this machine",
      "  --base <url>        address the sign-in link points at (default http://localhost:3000)",
    ],
    example: "pnpm yifshop quickstart --yes --email me@example.com",
  },
  {
    name: "dev",
    group: "Setup",
    script: "dev",
    summary: "Run the shop on http://localhost:3000",
    usage: "pnpm yifshop dev [next dev options]",
    details: ["Starts the Next.js development server. The admin is at /admin."],
    example: "pnpm yifshop dev",
  },
  {
    name: "check",
    group: "Setup",
    script: "check",
    summary: "Types, lint and tests (run before saying work is done)",
    usage: "pnpm yifshop check",
    details: ["Runs pnpm typecheck, pnpm lint and pnpm test. Tests need `pnpm yifshop db:setup` first."],
    example: "pnpm yifshop check",
  },
  {
    name: "db:start",
    group: "Database",
    script: "db:start",
    summary: "Start local Postgres in Docker and set the database up",
    usage: "pnpm yifshop db:start",
    details: [
      "Runs `docker compose up -d --wait db`, then creates, migrates and seeds the database if it is empty.",
    ],
    example: "pnpm yifshop db:start",
  },
  {
    name: "db:stop",
    group: "Database",
    script: "db:stop",
    summary: "Stop the local Postgres container (data is kept)",
    usage: "pnpm yifshop db:stop",
    details: ["Runs `docker compose down`."],
    example: "pnpm yifshop db:stop",
  },
  {
    name: "db:reset",
    group: "Database",
    script: "db:reset",
    summary: "Throw away the local database and start again",
    usage: "pnpm yifshop db:reset",
    details: [
      "Removes the Docker volume, starts a new Postgres, then migrates and seeds. Local data is lost.",
    ],
    example: "pnpm yifshop db:reset",
  },
  {
    name: "db:setup",
    group: "Database",
    script: "db:setup",
    summary: "Create, migrate and seed the database; prepare the test one",
    usage: "pnpm yifshop db:setup [--no-seed] [--seed-if-empty]",
    details: [
      "Seeding writes the seed file's products over edits made in the admin.",
      "  --no-seed         migrate without seeding",
      "  --seed-if-empty   seed only when there are no products yet",
    ],
    example: "pnpm yifshop db:setup --no-seed",
  },
  {
    name: "db:seed",
    group: "Database",
    script: "db:seed",
    summary: "Write the seed file's shop data (src/db/seed.ts) to the database",
    usage: "pnpm yifshop db:seed",
    details: ["Overwrites products from the seed file. Use `product add` on a running shop instead."],
    example: "pnpm yifshop db:seed",
  },
  {
    name: "db:generate",
    group: "Database",
    script: "db:generate",
    summary: "Write a migration after changing src/db/tables",
    usage: "pnpm yifshop db:generate",
    details: ["Creates a new file in drizzle/. Commit it. Never edit a migration that has been applied."],
    example: "pnpm yifshop db:generate",
  },
  {
    name: "db:migrate",
    group: "Database",
    script: "db:migrate",
    summary: "Apply pending migrations to the database in DATABASE_URL",
    usage: "pnpm yifshop db:migrate",
    details: ["Used once on a new production database; later deploys migrate by themselves."],
    example: "pnpm yifshop db:migrate",
  },
  {
    name: "product",
    group: "Products",
    script: "product",
    summary: "Add or update a product from a JSON file",
    usage: "pnpm yifshop product add --file <product.json> [--dry-run]",
    details: [
      "Adds the product, or updates the one with the same slug, through the admin's catalogue functions.",
      "  --dry-run   check everything against the database and save nothing",
      "The file format is in .claude/skills/add-product/SKILL.md.",
    ],
    example: "pnpm yifshop product add --file product.json --dry-run",
  },
  {
    name: "admin",
    group: "Admin",
    script: "admin",
    summary: "Create staff, reset a second factor, get a sign-in link",
    usage:
      "pnpm yifshop admin <create-owner|create|reset-totp|sign-in-link|dev-login> --email <address> [options]",
    details: [
      "  create-owner --email <a> --name <n>           the first owner",
      "  create --email <a> --name <n> --role <r>      staff or support (or owner)",
      "  reset-totp --email <a>                        reset a lost authenticator",
      "  sign-in-link --email <a> [--base <url>]       print a one-time sign-in link",
      "  dev-login --email <a> [--name <n>]            signed-in session for local development only",
    ],
    example: "pnpm yifshop admin dev-login --email me@example.com",
  },
  {
    name: "jobs",
    group: "Jobs",
    script: "jobs",
    summary: "List or run the scheduled jobs",
    usage: "pnpm yifshop jobs list | jobs run <job|all> [--batch <rows>] [--budget <seconds>]",
    details: [
      "The same jobs Vercel Cron calls: webhooks, payments, orders, subscriptions, cleanup.",
      "Exit code 1 if a job failed.",
    ],
    example: "pnpm yifshop jobs run all",
  },
  {
    name: "launch:check",
    group: "Launch",
    script: "launch:check",
    summary: "List what still blocks taking real money",
    usage: "pnpm yifshop launch:check [--env-file <file>]",
    details: [
      "Exit code 1 if anything fails. Only whether a secret is set is checked, never its value.",
      "  --env-file <file>   check a pulled production environment (vercel env pull)",
    ],
    example: "pnpm yifshop launch:check --env-file .env.production.local",
  },
  {
    name: "modules:check",
    group: "Launch",
    script: "modules:check",
    summary: "Prove each module (src/modules) can be removed: types, and with --test the tests",
    usage: "pnpm yifshop modules:check [<module> ...] [--all] [--test] [--dir <folder>] [--keep]",
    details: [
      "Copies the shop to a scratch folder, deletes the module, its tests and its line in src/modules/index.ts,",
      "and type-checks the copy. With no module named: each one alone, then all of them. See docs/modules.md.",
      "  --all            only the case with every module removed",
      "  --test           also run the tests in each copy (needs the test database)",
      "  --dir <folder>   where the copies go (default: the system's temp folder)",
      "  --keep           keep the copies afterwards",
    ],
    example: "pnpm yifshop modules:check pharmacy --test",
  },
  {
    name: "stripe:setup",
    group: "Launch",
    script: "stripe:setup",
    summary: "Create or update the Stripe webhook endpoint",
    usage: "pnpm yifshop stripe:setup --url <https://your-shop> [--live] [--dry-run]",
    details: [
      "Needs STRIPE_SECRET_KEY in .env.local or the environment.",
      "  --live      allow a live key",
      "  --dry-run   show the plan, never call Stripe",
    ],
    example: "pnpm yifshop stripe:setup --url https://myshop.example --dry-run",
  },
  {
    name: "docs",
    group: "Docs",
    script: "llms",
    summary: "Regenerate llms.txt and llms-full.txt (the template's docs for AI tools)",
    usage: "pnpm yifshop docs [--check]",
    details: [
      "Builds the llms.txt files from README.md, CLAUDE.md, docs/ and the skills.",
      "  --check   write nothing; exit 1 if the files are out of date",
    ],
    example: "pnpm yifshop docs",
  },
];

export function findCommand(name: string): Command | undefined {
  return COMMANDS.find((c) => c.name === name);
}

export function helpText(): string {
  const width = Math.max(...COMMANDS.map((c) => c.name.length)) + 2;
  const lines = [
    "Yifshop: one command for everything.",
    "",
    "Usage: pnpm yifshop <command> [options]",
    "       pnpm yifshop <command> --help",
  ];
  for (const group of GROUPS) {
    lines.push("", `${group}`);
    for (const c of COMMANDS.filter((x) => x.group === group)) {
      lines.push(`  ${c.name.padEnd(width)}${c.summary}`);
    }
  }
  lines.push(
    "",
    "Example: pnpm yifshop quickstart",
    "The older names still work: pnpm quickstart, pnpm admin, pnpm product, pnpm jobs and the rest.",
  );
  return lines.join("\n");
}

export function commandHelp(c: Command): string {
  return [
    `pnpm yifshop ${c.name}: ${c.summary}`,
    "",
    `Usage: ${c.usage}`,
    "",
    ...c.details,
    "",
    `Example: ${c.example}`,
  ].join("\n");
}

/** What to run for `pnpm yifshop <args>`: a help text to print, or a script to spawn. */
export type Plan =
  { kind: "help"; text: string; exitCode: number } | { kind: "run"; script: string; args: string[] };

export function plan(argv: string[]): Plan {
  const [name, ...rest] = argv;
  if (name === undefined || name === "help" || name === "--help" || name === "-h") {
    const target = name === "help" ? rest[0] : undefined;
    if (target) {
      const c = findCommand(target);
      if (!c) return unknown(target);
      return { kind: "help", text: commandHelp(c), exitCode: 0 };
    }
    return { kind: "help", text: helpText(), exitCode: 0 };
  }
  const c = findCommand(name);
  if (!c) return unknown(name);
  if (rest.length === 1 && (rest[0] === "--help" || rest[0] === "-h")) {
    return { kind: "help", text: commandHelp(c), exitCode: 0 };
  }
  return { kind: "run", script: c.script, args: rest };
}

function unknown(name: string): Plan {
  return { kind: "help", text: `Unknown command "${name}".\n\n${helpText()}`, exitCode: 1 };
}
