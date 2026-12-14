// Builds llms.txt (an index for AI tools, following https://llmstxt.org) and llms-full.txt (the
// same documents in one file) from README.md, CLAUDE.md, docs/ and the skills. No side effects on import;
// scripts/llms.ts writes the files.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const RAW_BASE = "https://raw.githubusercontent.com/jpaosull/yifshop/main";

/** One line for each document, shown in llms.txt. A file not listed here gets its first sentence. */
const DESCRIPTIONS: Record<string, string> = {
  "README.md": "What Yifshop is, what it includes, what it costs, how to start it and deploy it.",
  "CLAUDE.md":
    "The layout of the code and the rules it keeps (money, prices, order status, input, colours). Read before changing code.",
  "CONTRIBUTING.md": "How to contribute: setup, checks, conventions.",
  "SECURITY.md": "How to report a vulnerability.",
  "CHANGELOG.md": "What changed in each release.",
  "docs/features.md": "Sales and the EU 30-day price rule, pre-orders, coming soon, subscriptions, tax.",
  "docs/operations.md": "Fulfilment, returns, stock, purchase orders, shipping labels and scheduled jobs.",
  "docs/tax.md":
    "Tax worked out from where the business is based and a few yes/no questions, explained in plain words; rates by kind of goods.",
  "docs/modules.md":
    "Modules: the features a shop can remove (age-restricted goods, medicines), the hooks core asks them, how to remove or write one.",
  "docs/restricted-products.md":
    "Age-restricted products (alcohol, tobacco, vapes): the switches, age checks and payment providers.",
  "docs/medicines.md":
    "Non-prescription medicines: ingredient and clash checks, health questions, limits, pharmacist review, the EU logo.",
  "docs/deploy.md": "Deploy to Vercel with Neon and Resend, step by step, with every secret explained.",
  "docs/deploy-with-an-agent.md":
    "A checklist for an AI agent driving a browser to deploy the shop for a person.",
  "docs/updating.md": "Taking new template releases into your shop with the update workflow.",
  "docs/start.md":
    "Steps for an AI agent setting up a new Yifshop shop for a person, from an empty computer to a running shop.",
  "docs/ai-tools.md":
    "The Yifshop AI toolkit: the one-prompt start, shop skills, the shop's MCP server (Claude, Claude Code, Cursor, VS Code), the Claude Code plugin, pnpm yifshop, create-yifshop and llms.txt.",
  "docs/mcp.md": "The shop's MCP server: admin API tokens and connecting an AI tool to a deployed shop.",
  ".claude/skills/new-shop/SKILL.md": 'Skill: turn the template into the user\'s shop ("create my store").',
  ".claude/skills/add-product/SKILL.md":
    "Skill: add or change products (options, personalised fields, pre-order, sales, subscriptions, photos, stock).",
  ".claude/skills/customise-shop/SKILL.md":
    "Skill: change colours, name, delivery, tax, emails, pages and the home page.",
  ".claude/skills/design-storefront/SKILL.md":
    "Skill: design or redesign the storefront's look: palette, type, header and footer, home page sections, product cards and page.",
  "create-yifshop/README.md": "The npx create-yifshop command that starts a new shop.",
  "plugins/yifshop/README.md": "The Claude Code plugin: install it from this repository's marketplace.",
};

export type Doc = { path: string; title: string; description: string };

function firstHeading(text: string, fallback: string): string {
  const m = /^#\s+(.+)$/m.exec(stripFrontmatter(text));
  // Plain text for a Markdown link title: drop angle brackets altogether rather than try to strip tags.
  return m ? m[1]!.replace(/[<>]/g, "").trim() : fallback;
}

function stripFrontmatter(text: string): string {
  return text.startsWith("---\n") ? text.replace(/^---\n[\s\S]*?\n---\n/, "") : text;
}

function frontmatterField(text: string, field: string): string | undefined {
  const fm = /^---\n([\s\S]*?)\n---/.exec(text)?.[1];
  return fm ? new RegExp(`^${field}:\\s*(.+)$`, "m").exec(fm)?.[1]?.trim() : undefined;
}

function firstSentence(text: string): string {
  const body = stripFrontmatter(text)
    .split("\n\n")
    .map((p) => p.trim())
    .find((p) => p !== "" && !p.startsWith("#") && !p.startsWith("<") && !p.startsWith("!["));
  const one = (body ?? "").replace(/\s+/g, " ").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  const m = /^.*?[.!?](?=\s|$)/.exec(one);
  return (m ? m[0] : one).trim();
}

function describe(path: string, text: string): string {
  return DESCRIPTIONS[path] ?? frontmatterField(text, "description") ?? firstSentence(text);
}

function list(root: string, dir: string, pick: (name: string) => boolean): string[] {
  const full = join(root, dir);
  if (!existsSync(full)) return [];
  return readdirSync(full)
    .filter(pick)
    .sort()
    .map((n) => `${dir}/${n}`);
}

function doc(root: string, path: string): Doc | undefined {
  if (!existsSync(join(root, path))) return undefined;
  const text = readFileSync(join(root, path), "utf8");
  return { path, title: firstHeading(text, path), description: describe(path, text) };
}

export type Sections = { name: string; docs: Doc[] }[];

/** The AI toolkit's own docs, listed first after the README. */
const AI_TOOLKIT = ["docs/start.md", "docs/ai-tools.md", "docs/mcp.md"];

/** Every document, in the sections llms.txt shows. */
export function collect(root: string): Sections {
  const skillDirs = list(root, ".claude/skills", () => true).map((d) => `${d}/SKILL.md`);
  const pluginSkills = list(root, "plugins/yifshop/skills", () => true).map((d) => `${d}/SKILL.md`);
  const sections: Sections = [
    { name: "Start here", docs: ["README.md", "CLAUDE.md"].map((p) => doc(root, p)).filter(isDoc) },
    {
      name: "AI toolkit",
      docs: [...AI_TOOLKIT, "create-yifshop/README.md", "plugins/yifshop/README.md", ...pluginSkills]
        .map((p) => doc(root, p))
        .filter(isDoc),
    },
    {
      name: "Docs",
      docs: list(root, "docs", (n) => n.endsWith(".md"))
        .filter((p) => !AI_TOOLKIT.includes(p))
        .map((p) => doc(root, p))
        .filter(isDoc),
    },
    {
      name: "Skills (for Claude Code in a Yifshop repository)",
      docs: skillDirs.map((p) => doc(root, p)).filter(isDoc),
    },
    {
      name: "Optional",
      docs: ["CONTRIBUTING.md", "SECURITY.md", "CHANGELOG.md"].map((p) => doc(root, p)).filter(isDoc),
    },
  ];
  return sections.filter((s) => s.docs.length > 0);
}

function isDoc(d: Doc | undefined): d is Doc {
  return d !== undefined;
}

export function buildLlmsTxt(root: string): string {
  const out = [
    "# Yifshop",
    "",
    '> Yifshop is an open-source (MIT) template for a small online shop that the owner runs on their own Vercel, Postgres and Stripe accounts: storefront, checkout, subscriptions, tax, stock, fulfilment and an admin. It is a single Next.js 16 app (App Router, React 19, Tailwind 4, Drizzle, Better Auth), built to be started, changed and run with an AI agent. To set up a new shop for a person, follow docs/start.md. Inside a clone, the skills in .claude/skills ("create my store", "add a product", "change this") make changes the way the code expects. Every deployed shop has its own MCP server at /api/mcp for running it by chat. One command, `pnpm yifshop`, runs setup, products, admin, jobs and launch checks.',
    "",
    "The links below are raw Markdown on the main branch of https://github.com/jpaosull/yifshop. Read CLAUDE.md before changing code: it holds the rules for money, prices, order status and input. Inside a clone, read the same files locally.",
  ];
  for (const s of collect(root)) {
    out.push("", `## ${s.name}`, "");
    for (const d of s.docs) out.push(`- [${d.title}](${RAW_BASE}/${d.path}): ${d.description}`);
  }
  return `${out.join("\n")}\n`;
}

export function buildLlmsFull(root: string): string {
  const out = [
    "# Yifshop: full documentation",
    "",
    "> Every document listed in llms.txt, in one file. Generated by `pnpm yifshop docs`; do not edit.",
  ];
  for (const s of collect(root)) {
    for (const d of s.docs) {
      const text = stripFrontmatter(readFileSync(join(root, d.path), "utf8")).trim();
      out.push("", "---", "", `<!-- source: ${RAW_BASE}/${d.path} -->`, "", text);
    }
  }
  return `${out.join("\n")}\n`;
}
