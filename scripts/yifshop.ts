// One command for everything: `pnpm yifshop` lists the commands, `pnpm yifshop <command> --help` explains one.
// Each command runs the package.json script of the same purpose with your arguments unchanged, so
// `pnpm yifshop jobs run all` is `pnpm run jobs run all`. The table is in scripts/yifshop-commands.ts.
import { spawnSync } from "node:child_process";
import { plan } from "./yifshop-commands";

const p = plan(process.argv.slice(2));
if (p.kind === "help") {
  (p.exitCode === 0 ? console.log : console.error)(p.text);
  process.exit(p.exitCode);
}

const result = spawnSync("pnpm", ["run", p.script, ...p.args], {
  stdio: "inherit",
  shell: process.platform === "win32", // pnpm is pnpm.cmd there
});
if (result.error) {
  console.error(`Could not run pnpm: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
