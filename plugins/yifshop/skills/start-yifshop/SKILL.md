---
name: start-yifshop
description: Start a new online shop with Yifshop when the user does not have the repository yet. Use when they say "make me an online shop", "start a Yifshop", "set up a store with Yifshop", or ask how to begin. Creates the folder with `npx create-yifshop`, then hands over to the shop's own skills.
---

# Start a Yifshop shop

Use this when the user wants a shop and there is no Yifshop repository open. If the current folder already is one (its `package.json` is named `yifshop` or has `src/shop.config.ts`), stop: the repository's own skills (`new-shop`, `add-product`, `customise-shop`) do the work from there.

## What to tell them

Yifshop is an open-source (MIT) template for a small online shop that they own and run on their own Vercel, Postgres (Neon) and Stripe accounts: storefront, checkout, subscriptions, tax, stock, fulfilment and an admin. It has no platform or per-order fee beyond Stripe's. It is built to be shaped with Claude Code, so most changes are a sentence. Two or three lines are enough; do not recite the feature list.

## 1. Check the machine

Run these and report only what is missing:

- `node -v`: needs 20.19 or newer (or 22.12+).
- `pnpm -v`: if missing, `corepack enable` (it comes with Node) fixes it.
- `docker info`: Docker gives a local Postgres in one command. Without it they need a Postgres of their own, but they can still create the folder now.
- `git --version`.

## 2. Ask where and what

One message: the folder name for the shop (default `my-shop`) and the parent folder it should go in (default the current directory). Do not ask about products, colours or markets here: the `new-shop` skill asks those once the folder is open.

## 3. Create it

```bash
npx create-yifshop <name> --yes
```

`--yes` accepts the defaults (first git commit, `pnpm install`, local Postgres in Docker when it is running, then `pnpm quickstart`). Add `--no-install` if they want to install later, `--no-git` to skip the git commit. It downloads the latest release of `jpaosull/yifshop` without history and refuses a folder that is not empty. Use `--template <owner/repo>` for a fork and `--ref <tag|branch>` for a specific version.

If `npx` cannot find `create-yifshop` (the package may not be published yet) or there is no network access to npm, clone instead:

```bash
git clone --depth 1 https://github.com/jpaosull/yifshop.git <name>
cd <name>
rm -rf .git && git init && git add -A && git commit -m "Start from Yifshop"
pnpm install
```

If `pnpm quickstart` has not run, it needs Postgres: `pnpm db:start` (Docker), then `pnpm quickstart`. `pnpm yifshop` lists every command.

## 4. Hand over

Do not start customising the shop from this session: the shop's skills live inside the new folder and load when Claude Code is opened there. Tell the user, in these words:

> Your shop is in `<path>`. Open that folder in Claude Code (`cd <name> && claude`, or open it in your editor or the desktop app) and say: **create my store**.

From there Claude asks for the shop's name, products, countries and look, and gets it running. The deploy guide is `docs/deploy.md` in the new folder.

## Rules

- Never type secrets for the user, and never ask for Stripe, database or email keys in chat. Those go in `.env.local` or the host's secret store, by the user.
- Do not run `npm publish`, push, or create GitHub repositories unless they ask.
