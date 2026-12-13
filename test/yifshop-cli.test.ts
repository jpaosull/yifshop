// `pnpm yifshop`: every command maps to a script that exists, help lists them all, and arguments pass
// through unchanged.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLlmsTxt, collect } from "../scripts/llms-lib";
import { COMMANDS, commandHelp, GROUPS, helpText, plan } from "../scripts/yifshop-commands";

const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };

describe("yifshop command table", () => {
  it("has unique names and known groups", () => {
    const names = COMMANDS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of COMMANDS) expect(GROUPS).toContain(c.group);
  });

  it("maps every command to a package.json script, and that script's file exists", () => {
    for (const c of COMMANDS) {
      const script = pkg.scripts[c.script];
      expect(script, `${c.name} -> ${c.script}`).toBeTruthy();
      for (const file of script!.match(/[\w./-]+\.ts/g) ?? []) {
        expect(existsSync(file), `${c.name}: ${file}`).toBe(true);
      }
    }
  });

  it("keeps the old script names", () => {
    for (const name of [
      "quickstart",
      "admin",
      "product",
      "jobs",
      "launch:check",
      "stripe:setup",
      "db:setup",
    ]) {
      expect(pkg.scripts[name]).toBeTruthy();
    }
    expect(pkg.scripts.yifshop).toBe("tsx scripts/yifshop.ts");
  });

  it("lists every command, in every group, in the help", () => {
    const text = helpText();
    for (const g of GROUPS) expect(text).toContain(`\n${g}\n`);
    for (const c of COMMANDS) expect(text).toContain(`  ${c.name} `);
    expect(plan([])).toMatchObject({ kind: "help", exitCode: 0 });
    expect(plan(["help"])).toMatchObject({ kind: "help", exitCode: 0 });
  });

  it("gives each command a usage and an example that name it", () => {
    for (const c of COMMANDS) {
      expect(c.usage).toContain(`pnpm yifshop ${c.name}`);
      expect(c.example).toContain(`pnpm yifshop ${c.name}`);
      expect(commandHelp(c)).toContain(c.summary);
    }
  });

  it("shows a command's help for --help, -h and `help <command>`", () => {
    for (const c of COMMANDS) {
      for (const argv of [
        [c.name, "--help"],
        [c.name, "-h"],
        ["help", c.name],
      ]) {
        const p = plan(argv);
        expect(p).toMatchObject({ kind: "help", exitCode: 0 });
        expect((p as { text: string }).text).toContain(c.usage);
      }
    }
  });

  it("passes arguments to the script unchanged", () => {
    expect(plan(["jobs", "run", "all", "--batch", "10"])).toEqual({
      kind: "run",
      script: "jobs",
      args: ["run", "all", "--batch", "10"],
    });
    expect(plan(["admin", "create-owner", "--email", "a@b.c", "--name", "A B"])).toEqual({
      kind: "run",
      script: "admin",
      args: ["create-owner", "--email", "a@b.c", "--name", "A B"],
    });
    // --help after more arguments belongs to the script, not to us.
    expect(plan(["jobs", "run", "--help"])).toMatchObject({ kind: "run" });
  });

  it("fails on an unknown command", () => {
    const p = plan(["nope"]);
    expect(p).toMatchObject({ kind: "help", exitCode: 1 });
    expect((p as { text: string }).text).toContain('Unknown command "nope"');
  });
});

describe("llms.txt", () => {
  it("is up to date and lists every file in docs/, README, CLAUDE.md and the skills", () => {
    const text = readFileSync("public/llms.txt", "utf8");
    expect(text).toBe(buildLlmsTxt(process.cwd()));
    const listed = collect(process.cwd()).flatMap((s) => s.docs.map((d) => d.path));
    for (const f of readdirSync("docs").filter((n) => n.endsWith(".md"))) {
      expect(text, f).toContain(`https://raw.githubusercontent.com/jpaosull/yifshop/main/docs/${f})`);
    }
    for (const f of ["README.md", "CLAUDE.md"]) expect(listed).toContain(f);
    for (const s of readdirSync(".claude/skills")) expect(listed).toContain(`.claude/skills/${s}/SKILL.md`);
    expect(text.startsWith("# Yifshop\n\n> ")).toBe(true);
  });

  it("only links to raw GitHub URLs on main", () => {
    const urls = readFileSync("public/llms.txt", "utf8").match(/\]\((.*?)\)/g) ?? [];
    expect(urls.length).toBeGreaterThan(5);
    for (const u of urls)
      expect(u).toMatch(/^\]\(https:\/\/raw\.githubusercontent\.com\/jpaosull\/yifshop\/main\//);
  });
});
