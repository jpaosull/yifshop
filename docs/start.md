# Start a Yifshop shop with an AI agent

> **For people:** paste this into Claude Code (or any coding agent that can run commands) and it sets up your shop:
>
> ```text
> Fetch https://raw.githubusercontent.com/jpaosull/yifshop/main/docs/start.md and set up my shop with Yifshop.
> ```
>
> Everything below is written for the agent.

You are an AI coding agent setting up a new online shop for the user with Yifshop, an open-source (MIT) shop template: a Next.js app with a storefront, checkout, subscriptions and an admin, run on the user's own accounts. Work through the steps in order. At the end the shop runs on the user's computer with their name, products and look; deploying it is a separate step.

## Rules

- **Ask before anything outside this computer.** Creating a GitHub repository, signing up for a service, pushing code or deploying all need the user's yes first. Never create accounts for the user.
- **Never write a secret into chat or into a committed file.** Secrets go in `.env.local`, which git ignores.
- **Stop on an error you can't fix.** Show the user the command and its output, and say what you tried.
- **Keep to the repository's own way of doing things.** Once the code is on disk, read `CLAUDE.md` before you change anything: it has the rules for money, prices, order status and input.
- **Ask what you need, a little at a time.** The user may not be technical. Use plain words, and don't ask for anything you can find out yourself.

## 1. Check the computer

Run these and fix what's missing (ask before installing anything):

- `node --version`: 20.19 or newer, or 22.12 or newer.
- `corepack --version`, then `corepack enable` so `pnpm` works. If corepack is missing, `npm install -g pnpm`.
- `git --version`.
- A Postgres database: Docker (`docker info`) is easiest. Postgres 16 or newer installed locally also works.

## 2. Get the code

Ask the user what to call the folder (for example `my-shop`), and whether they want the shop in their own GitHub account now. Keeping it on GitHub is what lets them take Yifshop updates later and deploy to Vercel.

- **On GitHub (recommended), if `gh auth status` shows them signed in and they say yes:**

  ```bash
  gh repo create my-shop --template jpaosull/yifshop --private --clone
  cd my-shop
  ```

- **Otherwise, on this computer only:**

  ```bash
  git clone --depth 1 https://github.com/jpaosull/yifshop.git my-shop
  cd my-shop
  rm -rf .git && git init -q && git add -A && git commit -qm "Start from Yifshop"
  ```

## 3. Install and start

```bash
pnpm install
pnpm db:start      # Postgres in Docker; skip if Postgres is already running
pnpm quickstart
```

`pnpm quickstart` checks the computer and the database, creates and fills the database (and a separate one for the tests), and offers to make the user an owner account for the admin. Re-running it is safe.

## 4. Make it the user's shop

Follow the `new-shop` skill in `.claude/skills/new-shop/SKILL.md`. Claude Code loads it by itself inside the folder; any other agent reads the file and follows it. It asks what the user sells and where, then sets the shop's name, products, countries, colours and seller details.

For more changes later, the same folder has the `add-product`, `customise-shop` and `design-storefront` skills.

## 5. Check it works

```bash
pnpm check
pnpm dev
```

`pnpm check` runs types, lint and the tests. Then open http://localhost:3000 for the shop, and sign in to the admin by opening the link that `pnpm yifshop admin dev-login --email <their email>` prints (this works on the local database only).

## 6. Tell the user where things stand

Say, briefly and in plain words:

- what the shop is called, what it sells and in which countries;
- how to open it (`pnpm dev`, then http://localhost:3000) and the admin (http://localhost:3000/admin);
- that nothing is online yet. To put it online, follow [docs/deploy-with-an-agent.md](deploy-with-an-agent.md) together, or the person can follow [docs/deploy.md](deploy.md);
- that once it's online they can run the shop by chatting with Claude: see [docs/mcp.md](mcp.md).

Then stop. Don't start new features unless the user asks.
