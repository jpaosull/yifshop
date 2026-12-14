---
name: yifshop-docs
description: Answer "how do I ... in Yifshop" by reading the Yifshop docs: features (sales, pre-orders, subscriptions, tax), running a shop (fulfilment, stock, returns, jobs), age-restricted products, deploying to Vercel, taking updates, and the commands. Use for any question about how Yifshop works or where something lives.
---

# Answer questions about Yifshop from its docs

Answer from the documentation, not from memory: Yifshop's behaviour is specific (prices come from the database through one function, order status moves through one function, and so on), and the docs say which.

## 1. Find the docs

**Inside a Yifshop repository** (a `package.json` named `yifshop`, or `src/shop.config.ts` next to a `docs/` folder): read the local files. They are the version the user is running. Start with `CLAUDE.md` (layout and rules) and `llms.txt` at the repository root (the list of every doc with a line each).

**Anywhere else**: fetch the index, then only the pages you need.

- `https://raw.githubusercontent.com/jpaosull/yifshop/main/llms.txt`
- Not `https://<shop>/llms.txt`: a deployed shop serves its own llms.txt about what it sells, not the template's docs.
- Everything in one file, if the question is broad: `https://raw.githubusercontent.com/jpaosull/yifshop/main/llms-full.txt` (large; prefer single pages).

The index lists raw Markdown URLs. Fetch with WebFetch (or `curl -sL` in a shell) and read the relevant ones.

## 2. Where things usually are

| Question about | Read |
| --- | --- |
| What Yifshop is, costs, getting started | `README.md` |
| Code layout and the rules the code keeps | `CLAUDE.md` |
| Sales and the EU 30-day price rule, pre-orders, coming soon, subscriptions, tax | `docs/features.md` |
| Fulfilment, returns, stock, purchase orders, shipping labels, scheduled jobs | `docs/operations.md` |
| Alcohol, tobacco, vapes, age checks | `docs/restricted-products.md` |
| Deploying to Vercel, Neon, Resend, Stripe, secrets | `docs/deploy.md`, `docs/deploy-with-an-agent.md` |
| Taking new template releases | `docs/updating.md` |
| Adding a product, changing the look or text | the repository's `add-product`, `customise-shop` and `design-storefront` skills (`.claude/skills/*/SKILL.md`) |
| Commands | `pnpm yifshop` (lists them), `pnpm yifshop <command> --help` |

## 3. Answer

- Give the answer first, then where it comes from (file and heading), so the user can read more.
- Quote commands and file names exactly. If the docs and the code disagree, say so and trust the code.
- If the question is "how do I change X in my shop" and the user is in a Yifshop repository, follow the repository's skills rather than describing the steps.
- If the docs don't cover it, say that. Don't invent features: Yifshop is a template, so the answer may be "that is a code change in `src/...`" (CLAUDE.md names the place).
- Outside a repository and the user wants to build: point to the `start-yifshop` skill.
