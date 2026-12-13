// create-yifshop: download the Yifshop template into a new folder and get it ready to run.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { DEFAULT_DIR, parseArgs, USAGE } from "./args.mjs";
import { downloadTarball, resolveTarball } from "./download.mjs";
import { extractTarGz } from "./tar.mjs";

/** Same range as the shop's package.json engines: ^20.19.0 || >=22.12.0. */
export function nodeVersionOk(version) {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major === 20) return minor >= 19;
  if (major === 22) return minor >= 12;
  return major > 22;
}

/** @returns {{ok: true} | {ok: false, error: string}} The folder must not exist, or be empty. */
export function checkTarget(target) {
  if (!existsSync(target)) return { ok: true };
  if (!statSync(target).isDirectory()) return { ok: false, error: `${target} exists and is not a folder.` };
  if (readdirSync(target).length > 0) {
    return { ok: false, error: `${target} is not empty. Choose a new folder name, or empty it first.` };
  }
  return { ok: true };
}

function packageVersion() {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  return pkg.version;
}

/** Run a program with inherited output. Arguments are an array: nothing goes through a shell string. */
function defaultRun(cmd, args, { cwd, quiet = false } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    stdio: quiet ? "ignore" : "inherit",
    shell: process.platform === "win32" && cmd !== "git", // pnpm and docker may be .cmd files there
  });
  return r.error ? 127 : (r.status ?? 1);
}

function makePrompter({ interactive }) {
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  return {
    async ask(question, fallback) {
      if (!rl) return fallback;
      const a = (await rl.question(`${question} `)).trim();
      return a === "" ? fallback : a;
    },
    async confirm(question, defaultYes) {
      if (!rl) return defaultYes;
      const a = (await rl.question(`${question} ${defaultYes ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
      return a === "" ? defaultYes : a.startsWith("y");
    },
    close: () => rl?.close(),
  };
}

/**
 * @param {string[]} argv
 * @param {object} [deps] replaceable in tests: log, error, cwd, nodeVersion, run, fetch, prompter, tarball
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, deps = {}) {
  const log = deps.log ?? ((m = "") => console.log(m));
  const error = deps.error ?? ((m = "") => console.error(m));
  const run = deps.run ?? defaultRun;
  const cwd = deps.cwd ?? process.cwd();

  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    error(`${parsed.error}\n\n${USAGE}`);
    return 2;
  }
  const o = parsed.options;
  if (o.help) {
    log(USAGE);
    return 0;
  }
  if (o.version) {
    log(packageVersion());
    return 0;
  }

  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  if (!nodeVersionOk(nodeVersion)) {
    error(`Node ${nodeVersion} is too old. Yifshop needs Node 20.19 or newer (or 22.12+). Install a newer one from https://nodejs.org and try again.`);
    return 1;
  }

  const interactive = !o.yes && Boolean(process.stdin.isTTY && process.stdout.isTTY) && !process.env.CI;
  const prompter = deps.prompter ?? makePrompter({ interactive });
  try {
    const dir = o.dir ?? (await prompter.ask(`Folder name for your shop? (${DEFAULT_DIR})`, DEFAULT_DIR));
    const target = resolve(cwd, dir);
    const targetCheck = checkTarget(target);
    if (!targetCheck.ok) {
      error(targetCheck.error);
      return 1;
    }

    // 1. Download and extract, with no git history.
    let label = "local tarball";
    let tarball = deps.tarball;
    if (!tarball) {
      const found = await resolveTarball({ repo: o.template, ref: o.ref, fetch: deps.fetch });
      label = found.label;
      log(`\nDownloading ${o.template} (${label})...`);
      tarball = await downloadTarball(found.url, { fetch: deps.fetch });
    }
    const files = extractTarGz(tarball, target);
    log(`Created ${target} (${files} files).`);

    // 2. Git.
    if (o.git) {
      const gitOk = run("git", ["--version"], { quiet: true }) === 0;
      if (!gitOk) {
        log("\ngit isn't installed, so the folder is not a git repository yet. Install git, then run `git init` in it.");
      } else if (await prompter.confirm("\nStart a git repository with a first commit?", true)) {
        const ok =
          run("git", ["init", "-q"], { cwd: target }) === 0 &&
          run("git", ["add", "-A"], { cwd: target }) === 0 &&
          run("git", ["commit", "-q", "-m", `Start from Yifshop (${label})`], { cwd: target }) === 0;
        if (!ok) {
          log("The git step didn't finish (git may need your name and email: `git config --global user.name`). Run it yourself when ready.");
        }
      }
    }

    // 3. Install and set up.
    let installed = false;
    let failed = false;
    if (o.install) {
      if (run("pnpm", ["--version"], { quiet: true }) !== 0) {
        log(
          "\npnpm isn't installed. The easiest way is Corepack, which comes with Node:\n" +
            "  corepack enable\n" +
            "(or see https://pnpm.io/installation). Then, in the new folder:\n" +
            "  pnpm install",
        );
      } else if (await prompter.confirm("\nInstall dependencies now (pnpm install)?", true)) {
        installed = run("pnpm", ["install"], { cwd: target }) === 0;
        if (!installed) {
          failed = true;
          error("\npnpm install failed. Fix the problem shown above, then run `pnpm install` in the new folder.");
        }
      }
    }

    let databaseReady = false;
    if (installed) {
      const docker = run("docker", ["info"], { quiet: true }) === 0;
      if (docker) {
        if (await prompter.confirm("\nStart Postgres in Docker for local development (pnpm db:start)?", true)) {
          if (run("pnpm", ["db:start"], { cwd: target }) !== 0) {
            log("Postgres didn't start. You can try `pnpm db:start` again later.");
          } else if (await prompter.confirm("Set up the shop now (pnpm quickstart)?", true)) {
            databaseReady = run("pnpm", ["quickstart", ...(o.yes ? ["--yes"] : [])], { cwd: target }) === 0;
          }
        }
      } else {
        log("\nThe shop's database is Postgres. Docker isn't running or isn't installed, so I won't start one.");
        if (await prompter.confirm("Is Postgres already running here? Run pnpm quickstart now?", false)) {
          databaseReady = run("pnpm", ["quickstart", ...(o.yes ? ["--yes"] : [])], { cwd: target }) === 0;
        }
      }
    }

    // 4. Next steps.
    const folder = basename(target);
    const steps = [`cd ${folder}`];
    if (!installed) steps.push("pnpm install");
    if (!databaseReady) steps.push("pnpm db:start    # Postgres in Docker (or point DATABASE_URL at your own)", "pnpm quickstart  # database, test database, first admin");
    steps.push("pnpm dev           # http://localhost:3000, admin at /admin");
    log(`\nYour shop is ready in ${target}\n\nNext steps:\n${steps.map((s) => `  ${s}`).join("\n")}\n`);
    log('Then open the folder in Claude Code (https://claude.com/claude-code) and say: "create my store"');
    if (existsSync(resolve(target, "scripts", "yifshop.ts"))) log("\nEvery command the shop has is behind one: pnpm yifshop");
    return failed ? 1 : 0;
  } catch (err) {
    error(`\n${err instanceof Error ? err.message : err}`);
    return 1;
  } finally {
    prompter.close?.();
  }
}
