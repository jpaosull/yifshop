// create-yifshop/ is a standalone package with no dependencies and its own tests (node:test). Run them here
// so `pnpm check` covers it too.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("create-yifshop", () => {
  it("passes its own tests", () => {
    const r = spawnSync(process.execPath, ["--test", "create-yifshop/test/create-yifshop.test.mjs"], {
      encoding: "utf8",
    });
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  });
});
