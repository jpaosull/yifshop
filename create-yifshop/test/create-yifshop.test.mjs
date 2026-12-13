// Run with: node --test test/create-yifshop.test.mjs (npm test in this folder). No network.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { DEFAULT_TEMPLATE, parseArgs } from "../src/args.mjs";
import { checkTarget, main, nodeVersionOk } from "../src/cli.mjs";
import { downloadTarball, resolveTarball } from "../src/download.mjs";
import { extractTarGz, safeRelativePath, UnsafeArchiveError } from "../src/tar.mjs";

const scratch = mkdtempSync(join(tmpdir(), "create-yifshop-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const fresh = () => join(scratch, `case-${counter++}`);

/** One tar entry: a 512-byte header, then the content padded to 512 bytes. */
function entry(name, content = "", type = "0") {
  const body = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148); // checksum placeholder
  header.write(type, 156);
  header.write("ustar\0", 257);
  header.write("00", 263);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([header, body, pad]);
}
/** A pax record: "<length> key=value\n" where length counts itself. */
function pax(key, value) {
  const rest = ` ${key}=${value}\n`;
  let len = rest.length + 1;
  while (String(len).length + rest.length !== len) len = String(len).length + rest.length;
  return `${len}${rest}`;
}
const tgz = (...entries) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

describe("parseArgs", () => {
  it("defaults", () => {
    const r = parseArgs([]);
    assert.ok(r.ok);
    assert.deepEqual(
      { ...r.options },
      { dir: undefined, yes: false, install: true, git: true, template: DEFAULT_TEMPLATE, ref: undefined, help: false, version: false },
    );
  });
  it("reads a folder and every flag", () => {
    const r = parseArgs(["shop", "--yes", "--no-install", "--no-git", "--template", "me/fork", "--ref=v1.2.0"]);
    assert.ok(r.ok);
    assert.equal(r.options.dir, "shop");
    assert.equal(r.options.yes, true);
    assert.equal(r.options.install, false);
    assert.equal(r.options.git, false);
    assert.equal(r.options.template, "me/fork");
    assert.equal(r.options.ref, "v1.2.0");
  });
  it("accepts the folder after the flags and -y", () => {
    const r = parseArgs(["-y", "--ref", "feature/x", "shop"]);
    assert.ok(r.ok);
    assert.equal(r.options.dir, "shop");
    assert.equal(r.options.ref, "feature/x");
  });
  it("rejects what it doesn't understand", () => {
    assert.equal(parseArgs(["--nope"]).ok, false);
    assert.equal(parseArgs(["a", "b"]).ok, false);
    assert.equal(parseArgs(["--template"]).ok, false);
    assert.equal(parseArgs(["--template", "not-a-repo"]).ok, false);
    assert.equal(parseArgs(["--template", "a/b; rm -rf /"]).ok, false);
    assert.equal(parseArgs(["--ref", "../x"]).ok, false);
    assert.equal(parseArgs(["--ref", "a b"]).ok, false);
  });
});

describe("node version", () => {
  it("matches the shop's range", () => {
    assert.equal(nodeVersionOk("20.18.0"), false);
    assert.equal(nodeVersionOk("20.19.0"), true);
    assert.equal(nodeVersionOk("22.11.0"), false);
    assert.equal(nodeVersionOk("22.12.0"), true);
    assert.equal(nodeVersionOk("24.1.0"), true);
  });
});

describe("checkTarget", () => {
  it("allows a missing or empty folder", () => {
    const dir = fresh();
    assert.equal(checkTarget(dir).ok, true);
    mkdirSync(dir);
    assert.equal(checkTarget(dir).ok, true);
  });
  it("refuses a folder with anything in it, and a file", () => {
    const dir = fresh();
    mkdirSync(dir);
    writeFileSync(join(dir, ".hidden"), "x");
    assert.equal(checkTarget(dir).ok, false);
    assert.equal(checkTarget(join(dir, ".hidden")).ok, false);
  });
});

describe("extractTarGz", () => {
  it("extracts files and folders, dropping the top folder", () => {
    const dest = fresh();
    const n = extractTarGz(
      tgz(entry("yifshop-abc/", "", "5"), entry("yifshop-abc/package.json", '{"name":"x"}'), entry("yifshop-abc/src/a.ts", "export {}")),
      dest,
    );
    assert.equal(n, 2);
    assert.equal(readFileSync(join(dest, "package.json"), "utf8"), '{"name":"x"}');
    assert.equal(readFileSync(join(dest, "src", "a.ts"), "utf8"), "export {}");
  });
  it("handles a pax header's long path and a global header", () => {
    const dest = fresh();
    const long = `top/${"d/".repeat(60)}file.txt`;
    const rec = pax;
    const pax1 = rec("path", long);
    const global = rec("comment", "abc");
    const dest2 = extractTarGz(tgz(entry("pax_global_header", global, "g"), entry("PaxHeader", pax1, "x"), entry("short", "hi")), dest);
    assert.equal(dest2, 1);
    assert.equal(readFileSync(join(dest, ...long.split("/").slice(1)), "utf8"), "hi");
  });
  it("skips symlinks", () => {
    const dest = fresh();
    const n = extractTarGz(tgz(entry("top/link", "", "2"), entry("top/real", "ok")), dest);
    assert.equal(n, 1);
    assert.equal(existsSync(join(dest, "link")), false);
  });
  it("refuses a path that climbs out with ..", () => {
    const dest = fresh();
    const outside = join(dest, "..", "evil.txt");
    assert.throws(() => extractTarGz(tgz(entry("top/../../evil.txt", "bad")), dest), UnsafeArchiveError);
    assert.throws(() => extractTarGz(tgz(entry("top/a/../../../evil.txt", "bad")), dest), UnsafeArchiveError);
    assert.equal(existsSync(outside), false);
  });
  it("refuses an absolute path", () => {
    const dest = fresh();
    const target = join(scratch, "abs-target.txt");
    assert.throws(() => extractTarGz(tgz(entry(target, "bad")), dest), UnsafeArchiveError);
    assert.throws(() => extractTarGz(tgz(entry("/etc/evil", "bad")), dest), UnsafeArchiveError);
    assert.equal(existsSync(target), false);
  });
  it("refuses a traversal hidden in a pax header", () => {
    const dest = fresh();
    const body = pax("path", "top/../../evil2.txt");
    assert.throws(() => extractTarGz(tgz(entry("PaxHeader", body, "x"), entry("name", "bad")), dest), UnsafeArchiveError);
    assert.equal(existsSync(join(dest, "..", "evil2.txt")), false);
  });
  it("refuses an archive that unpacks to more than the cap", () => {
    const dest = fresh();
    const big = tgz(entry("top/zeros", "\0".repeat(64 * 1024)));
    assert.throws(() => extractTarGz(big, dest, { maxBytes: 16 * 1024 }), UnsafeArchiveError);
    assert.equal(existsSync(join(dest, "zeros")), false);
  });
  it("refuses a .git folder", () => {
    const dest = fresh();
    assert.throws(() => extractTarGz(tgz(entry("top/.git/hooks/post-checkout", "#!/bin/sh")), dest), UnsafeArchiveError);
    assert.throws(() => safeRelativePath("top/.git"), UnsafeArchiveError);
    assert.equal(safeRelativePath("top/docs/.gitkeep"), "docs/.gitkeep");
    assert.equal(existsSync(join(dest, ".git")), false);
  });
  it("safeRelativePath", () => {
    assert.equal(safeRelativePath("top/a/b.txt"), "a/b.txt");
    assert.equal(safeRelativePath("top/"), null);
    assert.equal(safeRelativePath("top/./a"), "a");
    assert.throws(() => safeRelativePath("top/..\\x"), UnsafeArchiveError);
    assert.throws(() => safeRelativePath("C:/x"), UnsafeArchiveError);
    assert.throws(() => safeRelativePath("top/a\0b"), UnsafeArchiveError);
  });
});

describe("resolveTarball", () => {
  const res = (ok, body) => async () => ({ ok, json: async () => body });
  it("uses the latest release's tag", async () => {
    const r = await resolveTarball({ repo: "a/b", fetch: res(true, { tag_name: "v1.0.0" }) });
    assert.equal(r.url, "https://codeload.github.com/a/b/tar.gz/v1.0.0");
  });
  it("falls back to the default branch when there is no release", async () => {
    const r = await resolveTarball({ repo: "a/b", fetch: res(false, {}) });
    assert.equal(r.url, "https://codeload.github.com/a/b/tar.gz/HEAD");
    const r2 = await resolveTarball({ repo: "a/b", fetch: async () => { throw new Error("offline"); } });
    assert.equal(r2.url, "https://codeload.github.com/a/b/tar.gz/HEAD");
  });
  it("uses --ref without asking GitHub", async () => {
    const r = await resolveTarball({ repo: "a/b", ref: "feature/x", fetch: async () => { throw new Error("no"); } });
    assert.equal(r.url, "https://codeload.github.com/a/b/tar.gz/feature/x");
  });
});

describe("downloadTarball", () => {
  /** A response whose body streams `n` chunks of 1 KiB and sends no content-length. */
  let pulled = 0;
  const streaming = (n) => async () => {
    let sent = 0;
    pulled = 0;
    const body = new ReadableStream({
      pull(c) {
        pulled += 1;
        if (sent++ < n) c.enqueue(new Uint8Array(1024));
        else c.close();
      },
    });
    return new Response(body, { status: 200 });
  };
  it("returns the body when it is under the cap", async () => {
    const buf = await downloadTarball("https://x.test/a.tgz", { fetch: streaming(4), maxBytes: 8 * 1024 });
    assert.equal(buf.length, 4 * 1024);
  });
  it("stops a body with no content-length as soon as it passes the cap", async () => {
    await assert.rejects(
      downloadTarball("https://x.test/a.tgz", { fetch: streaming(20_000), maxBytes: 8 * 1024 }),
      /larger than expected/,
    );
    assert.ok(pulled < 20, `read ${pulled} chunks`);
  });
});

describe("main", () => {
  const quiet = { log: () => {}, error: () => {}, run: () => 0, nodeVersion: "24.0.0" };
  it("creates the shop from a local tarball, with no install and no git", async () => {
    const cwd = fresh();
    mkdirSync(cwd);
    const calls = [];
    const code = await main(["my-shop", "--yes", "--no-install", "--no-git"], {
      ...quiet,
      cwd,
      run: (...a) => (calls.push(a), 0),
      tarball: tgz(entry("jpaosull-yifshop-1/package.json", "{}")),
    });
    assert.equal(code, 0);
    assert.equal(readFileSync(join(cwd, "my-shop", "package.json"), "utf8"), "{}");
    assert.deepEqual(calls, []);
  });
  it("refuses a non-empty folder and writes nothing", async () => {
    const cwd = fresh();
    mkdirSync(join(cwd, "shop"), { recursive: true });
    writeFileSync(join(cwd, "shop", "keep.txt"), "mine");
    const errors = [];
    const code = await main(["shop", "--yes", "--no-install", "--no-git"], {
      ...quiet,
      cwd,
      error: (m) => errors.push(m),
      tarball: tgz(entry("t/new.txt", "x")),
    });
    assert.equal(code, 1);
    assert.match(errors.join("\n"), /not empty/);
    assert.equal(existsSync(join(cwd, "shop", "new.txt")), false);
    assert.equal(readFileSync(join(cwd, "shop", "keep.txt"), "utf8"), "mine");
  });
  it("refuses an unsafe tarball with exit code 1", async () => {
    const cwd = fresh();
    mkdirSync(cwd);
    const code = await main(["shop", "--yes", "--no-install", "--no-git"], {
      ...quiet,
      cwd,
      tarball: tgz(entry("t/../../evil.txt", "x")),
    });
    assert.equal(code, 1);
    assert.equal(existsSync(join(cwd, "..", "evil.txt")), false);
  });
  it("runs git steps as argument arrays when asked", async () => {
    const cwd = fresh();
    mkdirSync(cwd);
    const calls = [];
    const code = await main(["shop", "--yes", "--no-install"], {
      ...quiet,
      cwd,
      run: (cmd, args) => (calls.push([cmd, ...args]), 0),
      tarball: tgz(entry("t/a.txt", "x")),
    });
    assert.equal(code, 0);
    assert.deepEqual(calls.map((c) => c.slice(0, 2).join(" ")), ["git --version", "git init", "git add", "git commit"]);
  });
  it("help and version exit 0; a bad flag exits 2", async () => {
    assert.equal(await main(["--help"], quiet), 0);
    assert.equal(await main(["--version"], quiet), 0);
    assert.equal(await main(["--wat"], quiet), 2);
  });
  it("stops on an old Node", async () => {
    assert.equal(await main(["x", "--yes"], { ...quiet, nodeVersion: "18.0.0" }), 1);
  });
});
