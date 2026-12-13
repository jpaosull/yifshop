# Updating your shop

Your shop started as a copy of the Yifshop template. A copy doesn't receive the template's later improvements and fixes by itself: an update means bringing a new template [release](https://github.com/jpaosull/yifshop/releases) into your repository. Vercel then builds it like any other change.

## See whether there is an update

Sign in to the admin as an owner. The home page has an **About this shop** card with the template version your shop runs and a **Check for updates** button. It asks GitHub for the template's latest release, shows its name with a link to its notes, and links to your repository's update workflow.

The version comes from `version` in `package.json`, which each template release sets. The template's GitHub repository is set in `src/lib/template/version.ts` (or the `TEMPLATE_REPO` environment variable).

## Take it with the update workflow

Your repository has a GitHub Actions workflow, `.github/workflows/update-shop.yml`, that does the git work:

1. In your repository on GitHub, open **Actions**, then **Update shop**, and press **Run workflow**. It also runs by itself every Monday.
2. It merges the release with your shop on a branch named `template-update/<version>` and opens a pull request. Vercel builds a preview of that branch.
3. Check the preview, then merge the pull request. Vercel deploys it.

What it does, and doesn't:

- **Your changes are kept.** It works out which template release your shop started from, then does a three-way merge between that release, your shop and the new release. Code you changed stays changed. Where you and the template changed the same lines of a file, it stops without pushing anything and lists the files in the run's summary; then update by hand (below).
- **It finds your starting point** by comparing your repository's first commit with the template's release tags. After the first update it reads it from a note in its own commit (`Template-Commit: ...`). If your first commit was edited and no release fits clearly, the run asks you to run it again with **based on** set to the release you started from, such as `v0.1.0`.
- **It never force-pushes** and never rewrites your history. Everything arrives as a pull request, unless you turn on auto-merge (below).
- **Database migrations apply on the production build.** If the update adds files to `drizzle/`, the pull request says so under "This update includes a database migration". The production build applies them when you merge (`vercel.json`). Preview builds leave the database alone, so pages that need the new migration may fail in the preview. A migration stays applied if you roll the site back, so don't roll back past an update that had one.
- **Files in `.github/workflows` are left alone**, unless you add the token below. GitHub doesn't let a workflow's own token change workflow files. When a release changes one, the pull request lists it; copy it from the release by hand, or add the token and run the update again.
- A pull request opened with the workflow's own token doesn't start your other GitHub workflows (such as CI). Vercel's preview still builds. To get CI on it, close and reopen the pull request, or use the token.

To pick a specific release, run the workflow with **version** set, such as `v0.3.0`.

## One-time GitHub settings

All optional. In your repository on GitHub:

- **Let the workflow open pull requests.** Settings, Actions, General, Workflow permissions: tick **Allow GitHub Actions to create and approve pull requests**. Without it the run pushes the branch and its summary links to the page where you open the pull request with one click.
- **`YIFSHOP_UPDATE_TOKEN`**, a repository secret (Settings, Secrets and variables, Actions). Make a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) for this repository only, with read and write access to **Contents**, **Pull requests** and **Workflows**. The workflow then uses it instead of its own token, so it can update workflow files too and doesn't need the setting above.
- **`YIFSHOP_AUTO_MERGE`**, a repository variable set to `1`: when an update merges cleanly, the workflow pushes it straight to your production branch instead of opening a pull request, and Vercel deploys it without anyone looking first.
- **`YIFSHOP_PRODUCTION_BRANCH`**, a repository variable, if Vercel deploys your site from a branch other than the repository's default branch.

## Keep your changes where updates expect them

Updates merge cleanly when your shop's own details live in the few places the template sets aside for them:

- `src/shop.config.ts`: name, seller, contact details, markets and other settings;
- `src/db/seed.ts`: your products for a fresh database;
- `public/`: logo, photos and other files;
- the theme colours on `:root` in `src/app/globals.css`, and the colours in `src/app/_brand/site.ts`.

The template changes these rarely, so they seldom conflict. Changes anywhere else are kept too, but the more of the template's own code you edit, the more often an update stops with a conflict for you to resolve. When you ask Claude to customise the shop, it keeps to these files where it can (`CLAUDE.md`).

## Updating by hand

When the workflow stops on a conflict, or you'd rather do it yourself. A copy made by the Deploy button or "Use this template" shares no history with the template, so tell git which template commit your shop started from (a graft), then merge as usual:

```bash
git clone https://github.com/<your-account>/<your-shop>.git
cd <your-shop>
git fetch https://github.com/jpaosull/yifshop.git main --tags
# The release your shop started from (or the commit the workflow's summary names).
git replace --graft "$(git rev-list --max-parents=0 HEAD)" v0.1.0
git merge v0.2.0
# Resolve the conflicts, run `pnpm check`, commit, then:
git push
```

The graft only exists in your local clone. The merge commit links the two histories, so later updates (by hand or by the workflow) find the common starting point without it. Pushing it brings the template's history into your repository. If GitHub refuses the push because that history changes files in `.github/workflows`, your git credentials need the workflow permission (with the GitHub CLI: `gh auth refresh -s workflow`).

## Releasing the template (for the template's maintainers)

Bump `version` in `package.json`, add the release to `CHANGELOG.md`, tag it `vX.Y.Z` on `main` and publish a GitHub release for the tag. Shops pick it up from the release, so the tag must be on `main` and the release must not be a draft or pre-release.
