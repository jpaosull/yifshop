# The Yifshop AI toolkit

Yifshop is built to be started, changed and run with an AI agent. This page lists every tool and how to set each one up. None of them is needed to run a shop.

## Start with one prompt

Paste this into [Claude Code](https://claude.com/claude-code), or any coding agent that can run commands:

```text
Fetch https://raw.githubusercontent.com/jpaosull/yifshop/main/docs/start.md and set up my shop with Yifshop.
```

The agent checks your computer, gets the code, starts the database, asks what you sell and where, and leaves you with a shop running on your computer. [docs/start.md](start.md) is the full set of steps it follows.

## What's in the toolkit

| Tool | What it's for | Where it lives |
| --- | --- | --- |
| [Shop skills](#1-shop-skills) | Create the shop, add products, change anything by asking | `.claude/skills/` in the repository |
| [The shop's MCP server](#2-the-shops-mcp-server) | Run a live shop by chatting: orders, stock, sales, products | `/api/mcp` on every deployed shop |
| [Claude Code plugin](#3-the-claude-code-plugin) | Start a shop, look things up in the docs and connect to a shop, from any folder | `plugins/yifshop/` |
| [`pnpm yifshop`](#4-pnpm-yifshop-one-command) | Every command the shop has, with help | `scripts/yifshop.ts` |
| [`create-yifshop`](#5-npx-create-yifshop) | Download and set up a new shop with one command | `create-yifshop/` |
| [Docs for AI tools](#6-docs-for-ai-tools-llmstxt) | Let any AI tool answer questions about Yifshop from its own docs | `llms.txt` in the repository |
| [The shop for AI assistants](#7-the-shop-for-ai-assistants) | Let AI assistants and search engines read what a live shop sells | `/llms.txt`, `/agents.md`, `/api/public` on every deployed shop |

## 1. Shop skills

Open the shop's folder in Claude Code and ask in your own words. The skills load by themselves:

| Skill | Try saying |
| --- | --- |
| `new-shop` | "Create my store." "Set up my shop: I sell candles in Ireland and the UK." |
| `add-product` | "Add a product: a hoodie in S, M and L, in black and grey, €55." "Put the mug on sale at 20% until Sunday." |
| `customise-shop` | "Make the buttons forest green." "Change the delivery price to €4.50." "Add an About page." |
| `design-storefront` | "Redesign the home page: warm and editorial, with a big photo and our story." "Make the shop feel more premium." |

Other agents can read the same files (`.claude/skills/<name>/SKILL.md`) and follow them. `CLAUDE.md` holds the rules every change keeps, plus short recipes for common code changes.

## 2. The shop's MCP server

Every deployed shop has an MCP server at `https://<your shop>/api/mcp`. MCP is how Claude and other AI assistants connect to outside tools. Connect one and run the shop by chatting:

- "How many orders came in this week, and what sold best?"
- "Which orders haven't shipped yet?"
- "Add 20 navy T-shirts to stock."
- "Put the mug on sale at 20% until Sunday."

Claude acts as you, never with more than your role allows, previews every change and asks before making it. Each change goes in the audit log. Refunds, cancellations and deletes stay in the admin.

**Set it up:**

1. In the admin, open **Connect Claude** and make a token. Leave every box unticked for read-only, or tick what Claude may change. Copy the token (it starts `yfs_`); it is shown once.
2. Add the shop to your AI tool. The admin page shows these with your shop's address and token filled in.

**Claude (claude.ai and the desktop app):** **Customize > Connectors > Add custom connector**, with the URL `https://<your shop>/api/mcp` and the token as an `Authorization: Bearer` header. [docs/mcp.md](mcp.md) has the steps.

**Claude Code:**

```bash
claude mcp add --transport http yifshop https://<your shop>/api/mcp \
  --header "Authorization: Bearer yfs_..."
```

**Cursor** (`~/.cursor/mcp.json`, so the token stays out of your project):

```json
{
  "mcpServers": {
    "yifshop": {
      "url": "https://<your shop>/api/mcp",
      "headers": { "Authorization": "Bearer yfs_..." }
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`; VS Code asks for the token and stores it, so it isn't in the file):

```json
{
  "inputs": [{ "type": "promptString", "id": "yifshop-token", "description": "Yifshop API token", "password": true }],
  "servers": {
    "yifshop": {
      "type": "http",
      "url": "https://<your shop>/api/mcp",
      "headers": { "Authorization": "Bearer ${input:yifshop-token}" }
    }
  }
}
```

**Other MCP clients:** any client that speaks MCP over Streamable HTTP and can send a header works.

Then ask "What does the shop look like today?". The full list of tools, scopes and safeguards is in [docs/mcp.md](mcp.md).

## 3. The Claude Code plugin

This repository is also a Claude Code plugin marketplace. Install the plugin once and use it from any folder:

```text
/plugin marketplace add jpaosull/yifshop
/plugin install yifshop@yifshop
```

It adds three skills:

- `start-yifshop`: starts a new shop when you have no code yet.
- `yifshop-docs`: answers "how do I ... in Yifshop" from the docs.
- `connect-shop`: connects Claude Code to a deployed shop's MCP server. You make the token in the admin and run the command yourself, so the token never goes through a chat.

The skills that change a shop (`new-shop`, `add-product`, `customise-shop`, `design-storefront`) stay in the repository and load when you open it. Check the manifests with `claude plugin validate .` and `claude plugin validate plugins/yifshop`.

## 4. `pnpm yifshop`: one command

Everything the shop can do from a terminal is behind one command. `pnpm yifshop` lists them in groups, and `pnpm yifshop <command> --help` shows one command's options.

| Group | Commands |
| --- | --- |
| Setup | `quickstart`, `dev`, `check` |
| Database | `db:start`, `db:stop`, `db:reset`, `db:setup`, `db:seed`, `db:generate`, `db:migrate` |
| Products | `product add --file product.json [--dry-run]` |
| Admin | `admin create-owner`, `create`, `reset-totp`, `sign-in-link`, `dev-login` |
| Jobs | `jobs list`, `jobs run <job\|all>` |
| Launch | `launch:check`, `stripe:setup` |
| Docs | `docs` (regenerates `llms.txt` and `llms-full.txt`) |

Each command runs the `package.json` script of the same name with your arguments unchanged, so `pnpm yifshop jobs run all` is `pnpm jobs run all`. The old script names keep working. The table is in `scripts/yifshop-commands.ts`; to add a command, add a script and a row there (a test checks that every row maps to a script that exists).

## 5. `npx create-yifshop`

> **Not published yet.** `create-yifshop` isn't on npm, so don't run `npx create-yifshop` until it is: a package someone else publishes under that name could be anything. Use [the prompt at the top of this page](#start-with-one-prompt) or clone the repository instead.

```bash
npx create-yifshop my-shop
```

A small package in `create-yifshop/` that downloads the latest release of this repository (the default branch if there is no release yet), extracts it, offers a first git commit, runs `pnpm install`, and offers Postgres in Docker and `pnpm quickstart`. Options: `--yes`, `--no-install`, `--no-git`, `--template <owner/repo>` for a fork, `--ref <tag|branch>`. See `create-yifshop/README.md`.

It has no dependencies and isn't part of the shop's install; its tests run with `node --test` in `create-yifshop/`.

**Publishing.** The maintainer publishes it by hand, from the `create-yifshop/` folder: bump `version` in `create-yifshop/package.json`, run `npm publish`, and check `npx create-yifshop@latest --version`. Nothing in this repository publishes it automatically. Until it is published, use the prompt at the top of this page, or clone the repository.

## 6. Docs for AI tools (`llms.txt`)

`llms.txt` follows the [llms.txt](https://llmstxt.org) convention: a short summary of Yifshop and a link to every document, so any AI tool can answer questions from the real docs instead of guessing. It is at the root of the repository, [`llms.txt`](../llms.txt), with [`llms-full.txt`](../llms-full.txt) holding every document in one file. They are not served by a running shop: a shop's own `/llms.txt`, `/llms-full.txt` and `/agents.md` describe what it sells, from live data ([discoverability](discoverability.md)).

Regenerate both after you add or change a doc:

```bash
pnpm yifshop docs          # write the files
pnpm yifshop docs --check  # exit 1 if they are out of date
```

A test fails when `llms.txt` doesn't list a file in `docs/` or the skills. Descriptions for new files are the first sentence of the file (or a skill's `description`); set a better one in `scripts/llms-lib.ts`.

## 7. The shop for AI assistants

Separate from the template's docs, every running shop describes itself to AI assistants and search engines from live data: `/llms.txt` and `/llms-full.txt` (what it sells, where, at what price, its delivery and policies), `/agents.md` (what an agent may do: read, never buy; a person completes every purchase at checkout), product feeds, a read-only public API at `/api/public` (version 1, 60 requests a minute per IP) and structured data on every product page. `discoverability` in `src/shop.config.ts` chooses which AI crawlers may read it, and `shoppingAgents` there turns on a shopping MCP server for customers' own assistants at `/api/mcp/shop` (no sign-in: search, compare, availability, delivery, policies, and a cart link the customer opens to pay; [docs/mcp.md](mcp.md), "For shoppers' AI assistants"). Everything is in [discoverability](discoverability.md); the admin's **Search and AI** page and the MCP tool `discoverability_report` show what is missing.
