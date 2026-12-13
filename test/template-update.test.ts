// The template version the admin shows, and "Check for updates" with GitHub faked.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { checkForTemplateUpdate } from "@/lib/template/update-check";
import {
  compareVersions,
  DEFAULT_TEMPLATE_REPO,
  isPlaceholderRepo,
  TEMPLATE_VERSION,
  templateRepo,
  updateWorkflowUrl,
} from "@/lib/template/version";

const REPO = "example-org/yifshop";

const release = (tag: string, extra: Record<string, unknown> = {}) =>
  vi.fn<typeof fetch>(async () =>
    Response.json({
      tag_name: tag,
      name: `Release ${tag}`,
      html_url: `https://github.com/${REPO}/releases/tag/${tag}`,
      published_at: "2026-12-01T10:00:00Z",
      ...extra,
    }),
  );

describe("template version", () => {
  it("is package.json's version", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    expect(TEMPLATE_VERSION).toBe(pkg.version);
    expect(TEMPLATE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("compares versions", () => {
    expect(compareVersions("0.2.0", "0.1.0")).toBeGreaterThan(0);
    expect(compareVersions("v0.1.0", "0.1.0")).toBe(0);
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("not a version", "0.1.0")).toBe(0);
  });

  it("reads the template repository from one place, with TEMPLATE_REPO overriding it", () => {
    expect(templateRepo(null)).toBe(DEFAULT_TEMPLATE_REPO);
    expect(templateRepo(REPO)).toBe(REPO);
    expect(templateRepo("not a repo")).toBeNull();
    expect(isPlaceholderRepo("OWNER/onepageshop")).toBe(true);
    expect(isPlaceholderRepo(DEFAULT_TEMPLATE_REPO)).toBe(false);
    expect(isPlaceholderRepo(REPO)).toBe(false);
    expect(updateWorkflowUrl("me/my-shop")).toBe(
      "https://github.com/me/my-shop/actions/workflows/update-shop.yml",
    );
    expect(updateWorkflowUrl(null)).toBeNull();
  });
});

describe("checkForTemplateUpdate", () => {
  it("reports a newer release with its name and notes link", async () => {
    const fetchImpl = release("v0.2.0");
    const r = await checkForTemplateUpdate({ current: "0.1.0", repo: REPO, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledWith(
      `https://api.github.com/repos/${REPO}/releases/latest`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(r).toEqual({
      ok: true,
      current: "0.1.0",
      updateAvailable: true,
      latest: {
        version: "0.2.0",
        name: "Release v0.2.0",
        url: `https://github.com/${REPO}/releases/tag/v0.2.0`,
        publishedAt: "2026-12-01T10:00:00Z",
      },
    });
  });

  it("says up to date for the same version", async () => {
    const r = await checkForTemplateUpdate({ current: "0.1.0", repo: REPO, fetchImpl: release("v0.1.0") });
    expect(r).toMatchObject({ ok: true, updateAvailable: false, latest: { version: "0.1.0" } });
  });

  it("only links into the template repository", async () => {
    const fetchImpl = release("v0.3.0", { html_url: "https://evil.example/phish" });
    const r = await checkForTemplateUpdate({ current: "0.1.0", repo: REPO, fetchImpl });
    expect(r.ok && r.latest.url).toBe(`https://github.com/${REPO}/releases/tag/v0.3.0`);
  });

  it("fails softly when GitHub can't be reached", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed");
    });
    const r = await checkForTemplateUpdate({ current: "0.1.0", repo: REPO, fetchImpl });
    expect(r).toMatchObject({ ok: false, current: "0.1.0" });
    expect(!r.ok && r.message).toMatch(/could not be reached/);
  });

  it("fails softly on a timeout, an error status or no releases", async () => {
    const hang = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
        ),
    );
    expect(
      (await checkForTemplateUpdate({ current: "0.1.0", repo: REPO, fetchImpl: hang, timeoutMs: 20 })).ok,
    ).toBe(false);
    const status = (code: number) => vi.fn<typeof fetch>(async () => new Response("{}", { status: code }));
    const notFound = await checkForTemplateUpdate({ current: "0.1.0", repo: REPO, fetchImpl: status(404) });
    expect(!notFound.ok && notFound.message).toMatch(/no published releases/);
    const limited = await checkForTemplateUpdate({ current: "0.1.0", repo: REPO, fetchImpl: status(403) });
    expect(!limited.ok && limited.message).toMatch(/limiting/);
    const bad = await checkForTemplateUpdate({ current: "0.1.0", repo: REPO, fetchImpl: release("latest") });
    expect(bad.ok).toBe(false);
  });

  it("doesn't call GitHub while the repository is the placeholder", async () => {
    const fetchImpl = release("v9.9.9");
    const r = await checkForTemplateUpdate({ current: "0.1.0", repo: "OWNER/onepageshop", fetchImpl });
    expect(r.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
