---
name: start-yifshop
description: Start a new online shop with Yifshop when the user does not have the repository yet. Use when they say "make me an online shop", "start a Yifshop", "set up a store with Yifshop", or ask how to begin. Gets the code from GitHub, installs it, then hands over to the shop's own skills.
---

# Start a Yifshop shop

Use this when the user wants a shop and there is no Yifshop repository open. If the current folder already is one (its `package.json` is named `yifshop` or has `src/shop.config.ts`), stop: the repository's own skills (`new-shop`, `add-product`, `customise-shop`, `design-storefront`) do the work from there.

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

Get the code from `jpaosull/yifshop` on GitHub. Don't use `npx create-yifshop` yet: it isn't published on npm, and a package under that name that someone else published could be anything.

If `gh auth status` shows them signed in, ask whether they want the shop in their own GitHub account now (recommended: it's how they deploy to Vercel and take Yifshop updates later). Only on a yes:

```bash
gh repo create <name> --template jpaosull/yifshop --private --clone
cd <name>
```

Otherwise:

```bash
git clone --depth 1 https://github.com/jpaosull/yifshop.git <name>
cd <name>
rm -rf .git && git init -q && git add -A && git commit -qm "Start from Yifshop"
```

Then install and set up:

```bash
pnpm install
pnpm db:start      # Postgres in Docker; skip if Postgres is already running
pnpm quickstart
```

`pnpm yifshop` lists every command. The full set of steps is in `docs/start.md` in the new folder.

## 4. Hand over

Do not start customising the shop from this session: the shop's skills live inside the new folder and load when Claude Code is opened there. Tell the user, in these words:

> Your shop is in `<path>`. Open that folder in Claude Code (`cd <name> && claude`, or open it in your editor or the desktop app) and say: **create my store**.

From there Claude asks for the shop's name, products, countries and look, and gets it running. The deploy guide is `docs/deploy.md` in the new folder.

## Rules

- Never type secrets for the user, and never ask for Stripe, database or email keys in chat. Those go in `.env.local` or the host's secret store, by the user.
- Do not run `npm publish`, push, or create GitHub repositories unless they say yes.
