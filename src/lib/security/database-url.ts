// Finds the Postgres connection string in a set of environment variables. Pure: it is given the variables,
// so src/lib/security/env.ts (the app), scripts/migrate.ts and drizzle.config.ts share one rule and tests
// can pass their own.
//
// The names are those that the Vercel Marketplace integrations set: Neon sets DATABASE_URL (pooled) and
// DATABASE_URL_UNPOOLED; POSTGRES_URL and POSTGRES_URL_NON_POOLING are the same pair under the other common
// names. The first pair with a URL wins, so a DATABASE_URL set by hand is never mixed with an unrelated
// POSTGRES_URL_NON_POOLING. A value that starts with `replace-with-` is a placeholder and counts as unset.

type Vars = Readonly<Record<string, string | undefined>>;

const PAIRS = [
  ["DATABASE_URL", "DATABASE_URL_UNPOOLED"],
  ["POSTGRES_URL", "POSTGRES_URL_NON_POOLING"],
] as const;

export const DATABASE_URL_NAMES: readonly string[] = PAIRS.map(([name]) => name);

function configured(vars: Vars, name: string): string | null {
  const v = vars[name]?.trim();
  return v && !v.toLowerCase().startsWith("replace-with-") ? v : null;
}

/** The URL the running app uses (pooled where the host offers one), or null when none is set. */
export function resolveDatabaseUrl(vars: Vars): string | null {
  for (const [name] of PAIRS) {
    const v = configured(vars, name);
    if (v) return v;
  }
  return null;
}

/** The URL migrations use: the direct (unpooled) one when there is one, else the app's URL. */
export function resolveMigrationUrl(vars: Vars): string | null {
  for (const [name, direct] of PAIRS) {
    const v = configured(vars, name);
    if (v) return configured(vars, direct) ?? v;
  }
  return null;
}
