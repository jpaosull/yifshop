// Regenerates llms.txt and llms-full.txt at the repository root (the files AI tools read to learn the
// template) from the README, CLAUDE.md, docs/ and the skills. They are not in public/: a running shop serves
// its own /llms.txt about what it sells (src/app/llms.txt, docs/discoverability.md).
//
//   pnpm yifshop docs           write both files
//   pnpm yifshop docs --check   write nothing; exit 1 if either is out of date
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildLlmsFull, buildLlmsTxt } from "./llms-lib";

const root = process.cwd();
const files = [
  ["llms.txt", buildLlmsTxt(root)],
  ["llms-full.txt", buildLlmsFull(root)],
] as const;

if (process.argv.includes("--check")) {
  const stale = files.filter(
    ([p, text]) => !existsSync(join(root, p)) || readFileSync(join(root, p), "utf8") !== text,
  );
  for (const [p] of stale) console.error(`${p} is out of date. Run: pnpm yifshop docs`);
  process.exit(stale.length > 0 ? 1 : 0);
}

for (const [p, text] of files) {
  writeFileSync(join(root, p), text);
  console.log(`Wrote ${p} (${text.length} characters)`);
}
