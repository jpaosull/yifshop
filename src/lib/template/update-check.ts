// "Check for updates" in the admin: asks GitHub for the template's latest release. GitHub's public API
// needs no token but allows 60 requests an hour per address (shared with other sites on a host like
// Vercel), so callers cache the answer, and every failure comes back as a message, never a throw.
import { compareVersions, isPlaceholderRepo, parseVersion } from "./version";

export type LatestRelease = { version: string; name: string; url: string; publishedAt: string | null };

export type UpdateCheck =
  | { ok: true; current: string; latest: LatestRelease; updateAvailable: boolean }
  | { ok: false; current: string; message: string };

export const UPDATE_CHECK_TIMEOUT_MS = 5_000;

export async function checkForTemplateUpdate(opts: {
  current: string;
  /** "owner/name", or null when not configured properly. */
  repo: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<UpdateCheck> {
  const { current, repo } = opts;
  const fail = (message: string): UpdateCheck => ({ ok: false, current, message });
  if (!repo) return fail("The template repository setting (TEMPLATE_REPO) isn't a GitHub owner/name.");
  if (isPlaceholderRepo(repo)) {
    return fail("The template's GitHub repository isn't set yet (src/lib/template/version.ts).");
  }

  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "yifshop-update-check",
      },
      signal: AbortSignal.timeout(opts.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    return fail("GitHub could not be reached. Try again later.");
  }
  if (res.status === 404) return fail(`${repo} has no published releases yet.`);
  if (res.status === 403 || res.status === 429)
    return fail("GitHub is limiting requests. Try again in an hour.");
  if (!res.ok) return fail(`GitHub answered ${res.status}. Try again later.`);

  let body: Record<string, unknown>;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    return fail("GitHub sent an answer that couldn't be read.");
  }
  const tag = typeof body.tag_name === "string" ? body.tag_name : "";
  const parsed = parseVersion(tag);
  if (!parsed) return fail(`The latest release (${tag.slice(0, 40) || "no tag"}) isn't a version number.`);
  const version = parsed.core.join(".") + (parsed.pre ? `-${parsed.pre}` : "");
  // Only ever link into the template's own repository.
  const htmlUrl = typeof body.html_url === "string" ? body.html_url : "";
  const url = htmlUrl.startsWith(`https://github.com/${repo}/`)
    ? htmlUrl
    : `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`;
  const name =
    typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 200) : `v${version}`;
  const publishedAt = typeof body.published_at === "string" ? body.published_at : null;
  return {
    ok: true,
    current,
    latest: { version, name, url, publishedAt },
    updateAvailable: compareVersions(version, current) > 0,
  };
}
