# Contributing

Thanks for helping. This is a template for small shops, so changes should be useful to any shop built from it.

## Set up

You need Node 20.19+ or 22.12+ (`nvm use` reads `.nvmrc`), pnpm, and Postgres.

```bash
pnpm install
pnpm db:start        # Postgres in Docker (or run your own Postgres)
pnpm quickstart       # creates, migrates and seeds the databases; offers to create an admin
pnpm dev
```

To get into `/admin` without an authenticator app: `pnpm admin dev-login --email you@example.com`. It only works locally.

## Before you open a pull request

- `pnpm check` passes: types, lint and tests.
- New behaviour has a test. Tests use their own database, never truncate, and fake Stripe and email.
- Read `CLAUDE.md`: it lists the rules the code follows (money as integer minor units, prices from the database, order status only through `moveOrder`, input validated with zod, theme tokens instead of raw colours).
- Nothing specific to one shop goes outside `src/shop.config.ts`, `src/db/seed.ts`, `public/` and the theme.
- Changing `src/db/tables/*`: run `pnpm db:generate` and commit the new file in `drizzle/`. Never edit a migration that has been applied.
- Keep pull requests small and say why.

## Reporting problems

Bugs and ideas: open an issue. Security problems: see `SECURITY.md`.
