// `pnpm modules:check`: prove a shop can delete a module (src/modules, docs/modules.md). For each case it
// copies the repository (the files git knows, with node_modules linked, not copied) to a scratch folder,
// deletes the module's folder, its tests (test/modules/<id>) and its line in src/modules/index.ts, then
// runs the type check there; with --test also core's tests. Nothing in this copy of the shop changes.
//
//   pnpm modules:check                       each module alone, then all of them
//   pnpm modules:check pharmacy              just that one removed
//   pnpm modules:check --all                 only "all of them removed"
//   pnpm modules:check --test                also run the tests in each copy (needs the test database)
//   pnpm modules:check --dir /tmp/x          where the copies go (default: the system's temp folder)
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const ROOT = resolve(import.meta.dirname, "..");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    test: { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    dir: { type: "string" },
    keep: { type: "boolean", default: false },
  },
});

const installed = readdirSync(join(ROOT, "src/modules"), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);
for (const p of positionals) {
  if (!installed.includes(p)) {
    console.error(`No module "${p}" in src/modules (there: ${installed.join(", ") || "none"}).`);
    process.exit(2);
  }
}
const cases: string[][] = values.all
  ? [installed]
  : positionals.length > 0
    ? [positionals]
    : [...installed.map((m) => [m]), ...(installed.length > 1 ? [installed] : [])];

/** src/modules/index.ts without the lines that import or list these modules. */
function withoutModules(index: string, ids: readonly string[]): string {
  const names = new Set<string>();
  for (const id of ids) {
    const m = new RegExp(`import\\s*\\{\\s*([\\w,\\s]+?)\\s*\\}\\s*from\\s*"\\./${id}";`).exec(index);
    for (const n of m?.[1]?.split(",") ?? []) if (n.trim()) names.add(n.trim());
  }
  return index
    .split("\n")
    .filter((line) => {
      if (ids.some((id) => line.includes(`from "./${id}"`))) return false;
      const code = line.split("//")[0] ?? "";
      return ![...names].some((n) => new RegExp(`\\b${n}\\b`).test(code));
    })
    .join("\n");
}

function copyRepo(to: string) {
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
  })
    .toString()
    .split("\0")
    .filter(Boolean);
  for (const f of files) {
    const from = join(ROOT, f);
    if (!existsSync(from)) continue; // deleted in the working tree
    mkdirSync(dirname(join(to, f)), { recursive: true });
    cpSync(from, join(to, f));
  }
  symlinkSync(join(ROOT, "node_modules"), join(to, "node_modules"), "dir");
  for (const env of [".env", ".env.local"])
    if (existsSync(join(ROOT, env))) cpSync(join(ROOT, env), join(to, env));
}

function run(cwd: string, cmd: string, args: string[]): boolean {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  return r.status === 0;
}

const base = values.dir ? resolve(values.dir) : tmpdir();
mkdirSync(base, { recursive: true });
const results: { removed: string; types: boolean; tests: boolean | null }[] = [];
for (const ids of cases) {
  const label = ids.join(" + ");
  const dir = mkdtempSync(join(base, `yifshop-without-${ids.join("-")}-`));
  console.log(`\n=== Without ${label} (${dir})`);
  copyRepo(dir);
  for (const id of ids) {
    rmSync(join(dir, "src/modules", id), { recursive: true, force: true });
    rmSync(join(dir, "test/modules", id), { recursive: true, force: true });
  }
  const indexFile = join(dir, "src/modules/index.ts");
  writeFileSync(indexFile, withoutModules(readFileSync(indexFile, "utf8"), ids));
  const types =
    run(dir, "pnpm", ["exec", "next", "typegen"]) && run(dir, "pnpm", ["exec", "tsc", "--noEmit"]);
  const tests = values.test ? run(dir, "pnpm", ["exec", "vitest", "run"]) : null;
  results.push({ removed: label, types, tests });
  if (!values.keep) rmSync(dir, { recursive: true, force: true });
}

console.log("\nRemoved                         Types   Tests");
for (const r of results) {
  const t = r.tests === null ? "-" : r.tests ? "pass" : "FAIL";
  console.log(`${r.removed.padEnd(32)}${(r.types ? "pass" : "FAIL").padEnd(8)}${t}`);
}
process.exit(results.every((r) => r.types && r.tests !== false) ? 0 : 1);
