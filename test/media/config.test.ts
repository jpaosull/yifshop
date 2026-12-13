// Photo storage settings: which driver is used, what complete R2 settings are, and the CSP for R2 photos.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chooseMediaDriver,
  mediaPublicBase,
  mediaPublicOrigin,
  r2ConfigFrom,
  r2Problems,
} from "@/lib/media/config";
import { buildCsp, splitOrigins } from "@/lib/security/csp";
import { env } from "@/lib/security/env";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const FULL = {
  R2_ACCOUNT_ID: ACCOUNT,
  R2_ACCESS_KEY_ID: "key",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_BUCKET: "shop-photos",
  R2_PUBLIC_URL: "https://images.example.test/",
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("R2 settings", () => {
  it("builds the R2 endpoint from the account id when all five are set", () => {
    expect(r2ConfigFrom(FULL)).toEqual({
      endpoint: `https://${ACCOUNT}.r2.cloudflarestorage.com`,
      accessKeyId: "key",
      secretAccessKey: "secret",
      bucket: "shop-photos",
      publicBase: "https://images.example.test",
    });
  });

  it("is off when any is missing, and says which", () => {
    for (const name of Object.keys(FULL) as (keyof typeof FULL)[]) {
      const vars = { ...FULL, [name]: "" };
      expect(r2ConfigFrom(vars), name).toBeNull();
      expect(r2Problems(vars).join(" "), name).toContain(name);
    }
    expect(r2Problems({})).toEqual([]);
    expect(r2Problems(FULL)).toEqual([]);
  });

  it("takes R2_ENDPOINT instead of the account id for another S3-compatible store", () => {
    const vars = { ...FULL, R2_ACCOUNT_ID: "", R2_ENDPOINT: "https://s3.eu-west-1.amazonaws.com/" };
    expect(r2ConfigFrom(vars)?.endpoint).toBe("https://s3.eu-west-1.amazonaws.com");
  });

  it("wants an https public URL (http only for localhost in development)", () => {
    expect(mediaPublicBase("http://images.example.test")).toBeNull();
    expect(mediaPublicBase("javascript:alert(1)")).toBeNull();
    expect(mediaPublicBase("https://images.example.test/?x=1")).toBeNull();
    expect(mediaPublicBase("https://pub-abc.r2.dev")).toBe("https://pub-abc.r2.dev");
    expect(mediaPublicBase("https://cdn.example.test/shop/")).toBe("https://cdn.example.test/shop");
    expect(mediaPublicOrigin("https://cdn.example.test/shop/")).toBe("https://cdn.example.test");
    expect(mediaPublicBase("http://localhost:9000/bucket", true)).toBe("http://localhost:9000/bucket");
    expect(mediaPublicBase("http://localhost:9000/bucket", false)).toBeNull();
    expect(r2ConfigFrom({ ...FULL, R2_PUBLIC_URL: "http://images.example.test" })).toBeNull();
  });
});

describe("storage selection", () => {
  const r2 = r2ConfigFrom(FULL);
  it("uses R2 when it is set up, local files only outside production, otherwise none", () => {
    expect(chooseMediaDriver({ r2, isProd: true })).toBe("r2");
    expect(chooseMediaDriver({ r2, isProd: false })).toBe("r2");
    expect(chooseMediaDriver({ r2: null, isProd: false })).toBe("local");
    expect(chooseMediaDriver({ r2: null, isProd: true })).toBe("none");
  });

  it("reads the environment through env.ts", () => {
    for (const k of [...Object.keys(FULL), "R2_ENDPOINT"]) vi.stubEnv(k, "");
    expect(env.mediaDriver()).toBe("local");
    vi.stubEnv("NODE_ENV", "production");
    expect(env.mediaDriver()).toBe("none");
    for (const [k, v] of Object.entries(FULL)) vi.stubEnv(k, v);
    expect(env.mediaDriver()).toBe("r2");
    expect(env.r2()?.bucket).toBe("shop-photos");
  });
});

describe("Content-Security-Policy for R2 photos", () => {
  it("allows images from the R2 public origin, alongside CSP_IMG_ORIGINS", () => {
    vi.stubEnv("R2_PUBLIC_URL", "https://images.example.test/photos/");
    vi.stubEnv("CSP_IMG_ORIGINS", "https://cdn.example.test");
    const img = splitOrigins(env.cspImgOrigins(), false);
    expect(img).toEqual(["https://cdn.example.test", "https://images.example.test"]);
    const csp = buildCsp({ mode: "static", isDev: false, imgOrigins: img });
    expect(csp).toMatch(
      /img-src 'self' blob: data: https:\/\/cdn\.example\.test https:\/\/images\.example\.test;/,
    );
  });

  it("adds nothing when R2 isn't set", () => {
    vi.stubEnv("R2_PUBLIC_URL", "");
    vi.stubEnv("CSP_IMG_ORIGINS", "");
    expect(splitOrigins(env.cspImgOrigins(), false)).toEqual([]);
    expect(buildCsp({ mode: "static", isDev: false, imgOrigins: [] })).toContain(
      "img-src 'self' blob: data:;",
    );
  });
});
