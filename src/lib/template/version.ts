// Which Yifshop template release this shop is built from, and where releases come from.
//
// The version is package.json's "version", read when the app is built (the bundler inlines it), so it is
// whatever the last template update brought in. Bump it there when releasing the template.

import { env } from "@/lib/security/env";
import pkg from "../../../package.json";

export const TEMPLATE_VERSION: string = pkg.version;

/**
 * The GitHub repository the template is released from. Change it here once the template has a home, or
 * set TEMPLATE_REPO. The update workflow (.github/workflows/update-shop.yml) has its own TEMPLATE_REPO.
 */
export const DEFAULT_TEMPLATE_REPO = "jpaosull/yifshop";

/** The workflow that brings a template release into a shop's repository. */
export const UPDATE_WORKFLOW_FILE = "update-shop.yml";

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

/** "owner/name" of the template repository, or null when it is malformed. */
export function templateRepo(value: string | null = env.templateRepo()): string | null {
  const repo = (value ?? DEFAULT_TEMPLATE_REPO).trim();
  return REPO.test(repo) ? repo : null;
}

/** True while the repository is still the placeholder (the template has no GitHub home yet). */
export function isPlaceholderRepo(repo: string): boolean {
  return repo.toLowerCase().startsWith("owner/");
}

/** The shop's own "Update shop" workflow page on GitHub, when Vercel says which repository it deploys. */
export function updateWorkflowUrl(deployRepo: string | null = env.deployRepository()): string | null {
  return deployRepo ? `https://github.com/${deployRepo}/actions/workflows/${UPDATE_WORKFLOW_FILE}` : null;
}

type Parsed = { core: [number, number, number]; pre: string | null };

export function parseVersion(value: string): Parsed | null {
  const m = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    value.trim(),
  );
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null } : null;
}

/** Negative when a is older than b, positive when newer, 0 when equal or either can't be read. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (const [i, n] of x.core.entries()) {
    const d = n - y.core[i as 0 | 1 | 2];
    if (d !== 0) return d;
  }
  // 1.0.0-beta comes before 1.0.0; pre-releases aren't compared further.
  if (x.pre && !y.pre) return -1;
  if (!x.pre && y.pre) return 1;
  return 0;
}
