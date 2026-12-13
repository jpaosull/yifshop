// Small pure helpers shared by the scripts and their tests. No side effects on import.

/** True if `version` (e.g. "22.4.0") satisfies the engines range in package.json: ^20.19.0 || >=22.12.0. */
export function nodeVersionOk(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major === 20) return minor >= 19;
  if (major === 22) return minor >= 12;
  return major > 22;
}

/** Is this connection string for a database on this machine? */
export function isLocalUrl(url: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The variables .env.example marks REQUIRED: a comment containing REQUIRED covers the assignments that
 * follow it, up to a blank line or the next comment that comes after an assignment.
 */
export function requiredFromEnvExample(text: string): string[] {
  const names: string[] = [];
  let required = false;
  let sawVar = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") {
      required = false;
    } else if (line.startsWith("#")) {
      if (/REQUIRED/.test(line)) {
        required = true;
        sawVar = false;
      } else if (sawVar) {
        required = false;
      }
    } else {
      const m = /^([A-Z][A-Z0-9_]*)=/.exec(line);
      if (m && required) {
        names.push(m[1]!);
        sawVar = true;
      }
    }
  }
  return names;
}
