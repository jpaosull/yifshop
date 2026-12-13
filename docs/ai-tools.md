# Tools for developers and AI agents

Four pieces help you, or an AI agent, start and run a Yifshop shop. None of them is needed to run a shop.

## `pnpm yifshop`: one command

Everything the shop can do from a terminal is behind one command. `pnpm yifshop` lists them in groups, and `pnpm yifshop <command> --help` shows one command's options.

| Group | Commands |
| --- | --- |
| Setup | `quickstart`, `dev`, `check` |
| Database | `db:start`, `db:stop`, `db:reset`, `db:setup`, `db:seed`, `db:generate`, `db:migrate` |
| Products | `product add --file product.json [--dry-run]` |
| Admin | `admin create-owner`, `create`, `reset-totp`, `sign-in-link`, `dev-login` |
| Jobs | `jobs list`, `jobs run <job\|all>` |
| Launch | `launch:check`, `stripe:setup` |
| Docs | `docs` (regenerates `public/llms.txt`) |

Each command runs the `package.json` script of the same name with your arguments unchanged, so `pnpm yifshop jobs run all` is `pnpm jobs run all`. The old script names keep working. The table is in `scripts/yifshop-commands.ts`; to add a command, add a script and a row there (a test checks that every row maps to a script that exists).

## `npx create-yifshop my-shop`

A small package in `create-yifshop/` that starts a shop without git or a template button: it downloads the latest release of this repository (the default branch if there is no release yet), extracts it, offers a first git commit, runs `pnpm install`, and offers Postgres in Docker and `pnpm quickstart`. Options: `--yes`, `--no-install`, `--no-git`, `--template <owner/repo>` for a fork, `--ref <tag|branch>`. See `create-yifshop/README.md`.

It has no dependencies and isn't part of the shop's install; its tests (`node --test`) run as part of `pnpm check`.

**Publishing.** The maintainer publishes it by hand, from the `create-yifshop/` folder: bump `version` in `create-yifshop/package.json`, run `npm publish`, and check `npx create-yifshop@latest --version`. Until then, `npx create-yifshop` doesn't exist on npm; clone the repository instead (the `start-yifshop` skill does that when `npx` can't find it). Nothing in this repository publishes it automatically.

## The Claude Code plugin

This repository is also a Claude Code plugin marketplace (`.claude-plugin/marketplace.json`) with one plugin, `yifshop` (`plugins/yifshop/`). Install it in Claude Code:

```
/plugin marketplace add jpaosull/yifshop
/plugin install yifshop@yifshop
```

It adds three skills:

- `start-yifshop`: for someone who has no repository yet. Explains Yifshop, runs `npx create-yifshop`, then says to open the new folder.
- `yifshop-docs`: answers "how do I ... in Yifshop" from the docs (local ones in a repository, the GitHub ones listed in `llms.txt` otherwise).
- `connect-shop`: connects Claude Code to a deployed shop's MCP server. You create an admin API token in the admin and run `claude mcp add --transport http yifshop https://<shop>/api/mcp --header "Authorization: Bearer <token>"` yourself, so the token never goes through a chat.

The skills for changing a shop (`new-shop`, `add-product`, `customise-shop`) are not in the plugin: they stay in `.claude/skills/` and load when the repository is opened. Check the manifests with `claude plugin validate .` and `claude plugin validate plugins/yifshop`.

## `llms.txt`

`public/llms.txt` follows the [llms.txt](https://llmstxt.org) convention: a title, a summary, and links to every document (README, CLAUDE.md, `docs/`, the skills) with a line each, as raw GitHub URLs on `main`. It is served at `/llms.txt` on a deployed shop too. `public/llms-full.txt` holds the same documents in one file.

Regenerate both after you add or change a doc:

```bash
pnpm yifshop docs          # write the files
pnpm yifshop docs --check  # exit 1 if they are out of date
```

A test fails when `llms.txt` doesn't list a file in `docs/` or the skills. Descriptions for new files are the first sentence of the file (or a skill's `description`); set a better one in `scripts/llms-lib.ts`.
