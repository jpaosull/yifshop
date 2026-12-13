// Finding and fetching the template's tarball from GitHub. `fetch` is passed in so tests never use the network.

const MAX_BYTES = 200 * 1024 * 1024;
const encodeRef = (ref) => ref.split("/").map(encodeURIComponent).join("/");
const HEADERS = { "User-Agent": "create-yifshop", Accept: "application/vnd.github+json" };

/**
 * Where to download from. With `ref`, that tag or branch. Otherwise the latest GitHub release, and if the
 * repository has none (or GitHub can't be asked), its default branch.
 * @returns {Promise<{url: string, label: string}>}
 */
export async function resolveTarball({ repo, ref, fetch = globalThis.fetch }) {
  const codeload = (r) => `https://codeload.github.com/${repo}/tar.gz/${encodeRef(r)}`;
  if (ref) return { url: codeload(ref), label: ref };
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      const body = await res.json();
      if (typeof body.tag_name === "string" && body.tag_name !== "") {
        return { url: codeload(body.tag_name), label: `release ${body.tag_name}` };
      }
    }
  } catch {
    // fall through to the default branch
  }
  return { url: codeload("HEAD"), label: "the default branch" };
}

/** @returns {Promise<Buffer>} */
export async function downloadTarball(url, { fetch = globalThis.fetch } = {}) {
  const res = await fetch(url, { headers: { "User-Agent": "create-yifshop" }, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Could not download ${url}: HTTP ${res.status}. Check the --template and --ref values.`);
  const length = Number(res.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) throw new Error("The download is larger than expected; stopping.");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error("The download is larger than expected; stopping.");
  return buf;
}
