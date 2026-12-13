# create-yifshop

Start a new [Yifshop](https://github.com/jpaosull/yifshop) online shop in one command.

```bash
npx create-yifshop my-shop
```

It downloads the latest Yifshop release into `my-shop/` (without git history), starts a git repository with a first commit, installs the dependencies with pnpm, and offers to start Postgres in Docker and run `pnpm quickstart`. It ends with what to do next: open the folder in [Claude Code](https://claude.com/claude-code) and say "create my store".

You need Node.js 20.19 or newer (or 22.12+). pnpm is used for the shop itself; if you don't have it, `corepack enable` (it comes with Node) installs it. Docker is optional and only used for a local Postgres.

## Options

```
npx create-yifshop [folder] [options]

  --yes, -y                accept every default and ask nothing
  --no-install             don't run pnpm install (or set up the database)
  --no-git                 don't run git init or make a first commit
  --template <owner/repo>  start from a fork instead of jpaosull/yifshop
  --ref <tag|branch>       use this tag or branch instead of the latest release
  --help, -h               show this help
  --version, -v            show the version
```

The folder defaults to `my-shop`. A folder that exists and isn't empty is refused.

## What it does and doesn't do

- Downloads a tarball from GitHub (the latest release, or the default branch if the repository has no release yet) and extracts it into the new folder only. Paths that would land outside it are refused, and links in the archive are skipped.
- Runs `git`, `pnpm` and `docker` with fixed argument lists, never through a shell string built from your input.
- Has no dependencies, only Node's built-in modules.
- Never touches anything outside the new folder, never asks for keys or passwords, and doesn't send anything anywhere except the download requests to `api.github.com` and `codeload.github.com`.

## Develop

```bash
cd create-yifshop
npm test            # node --test, no network
node bin/create-yifshop.mjs ../scratch/my-shop --yes --no-install
```

It is not part of the shop's install (there is no workspace); the shop's `pnpm check` runs its tests.

## Publishing (maintainers)

From this folder, after bumping `version` in `package.json`: `npm publish`. Nothing else is needed, and `files` limits the package to `bin/`, `src/`, the README and the licence. See `docs/ai-tools.md` in the repository.

MIT licensed.
