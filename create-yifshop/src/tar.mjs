// A small, strict tar.gz extractor, so the package needs no dependencies. It only writes regular files and
// folders, and only inside the destination folder: anything that would land outside it (an absolute path, a
// ".." segment, a path through a symlink) is refused with an error. Links and special files are skipped.
import { mkdirSync, writeFileSync, lstatSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { gunzipSync } from "node:zlib";

const BLOCK = 512;
/** The most an archive may unpack to (the template is a few MB): a gzip bomb stops here, not in memory. */
export const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;

export class UnsafeArchiveError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnsafeArchiveError";
  }
}

function text(buf, start, length) {
  const end = buf.indexOf(0, start);
  const stop = end === -1 || end > start + length ? start + length : end;
  return buf.toString("utf8", start, stop);
}

function octal(buf, start, length) {
  const s = text(buf, start, length).trim();
  if (s === "") return 0;
  if (!/^[0-7]+$/.test(s)) throw new UnsafeArchiveError(`Bad number in archive header: "${s}"`);
  return Number.parseInt(s, 8);
}

/** Parse key=value records of a pax extended header. */
function paxRecords(data) {
  const out = {};
  let i = 0;
  while (i < data.length) {
    const space = data.indexOf(0x20, i);
    if (space === -1) break;
    const len = Number.parseInt(data.toString("utf8", i, space), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = data.toString("utf8", space + 1, i + len - 1);
    const eq = record.indexOf("=");
    if (eq !== -1) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

/**
 * The path an entry may be written to, relative to the destination, with the first `strip` segments removed.
 * Returns null for an entry that is only the stripped folder. Throws for an unsafe path.
 */
export function safeRelativePath(name, strip = 1) {
  if (name.includes("\0")) throw new UnsafeArchiveError(`Unsafe path in archive (NUL byte): ${JSON.stringify(name)}`);
  const normalised = name.replace(/\\/g, "/");
  if (isAbsolute(name) || normalised.startsWith("/") || /^[A-Za-z]:/.test(normalised)) {
    throw new UnsafeArchiveError(`Unsafe path in archive (absolute): ${name}`);
  }
  const parts = normalised.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.includes("..")) throw new UnsafeArchiveError(`Unsafe path in archive (contains ".."): ${name}`);
  const rest = parts.slice(strip);
  // A .git folder in the archive could carry hooks or config that run in the new shop: never write one.
  if (rest[0] === ".git") throw new UnsafeArchiveError(`Unsafe path in archive (a .git folder): ${name}`);
  return rest.length === 0 ? null : rest.join("/");
}

/**
 * Extract a .tar.gz held in memory into `dest`, dropping the first path segment of every entry (GitHub wraps
 * a repository in one folder). Returns the number of files written.
 */
export function extractTarGz(gz, dest, { strip = 1, maxBytes = MAX_UNPACKED_BYTES } = {}) {
  const root = resolve(dest);
  let data;
  try {
    data = gunzipSync(gz, { maxOutputLength: maxBytes });
  } catch (err) {
    if (err instanceof RangeError || err?.code === "ERR_BUFFER_TOO_LARGE") {
      throw new UnsafeArchiveError("The archive unpacks to more than expected; stopping.");
    }
    throw err;
  }
  mkdirSync(root, { recursive: true });
  let offset = 0;
  let files = 0;
  let nextPath;
  let globalPax = {};

  while (offset + BLOCK <= data.length) {
    const header = data.subarray(offset, offset + BLOCK);
    if (header.every((b) => b === 0)) break; // end of archive
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    let name = text(header, 0, 100);
    const prefix = text(header, 345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const body = data.subarray(offset + BLOCK, offset + BLOCK + size);
    if (body.length < size) throw new UnsafeArchiveError("The archive is cut short.");
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;

    if (type === "g") {
      globalPax = { ...globalPax, ...paxRecords(body) };
      continue;
    }
    if (type === "x") {
      nextPath = paxRecords(body).path;
      continue;
    }
    if (type === "L") {
      nextPath = text(body, 0, body.length);
      continue;
    }
    const entryName = nextPath ?? globalPax.path ?? name;
    nextPath = undefined;

    if (type !== "0" && type !== "5" && type !== "7") continue; // links, devices: not extracted
    const rel = safeRelativePath(entryName, strip);
    if (rel === null) continue;
    const target = resolve(root, rel);
    if (target !== root && !target.startsWith(root + sep)) {
      throw new UnsafeArchiveError(`Unsafe path in archive (outside the folder): ${entryName}`);
    }
    refuseSymlinkedParents(root, target);
    if (type === "5") {
      mkdirSync(target, { recursive: true });
    } else {
      mkdirSync(dirname(target), { recursive: true });
      const mode = (octal(header, 100, 8) & 0o111) !== 0 ? 0o755 : 0o644;
      writeFileSync(target, body, { mode });
      files += 1;
    }
  }
  return files;
}

/** No folder between the destination and the file may be a symlink (we never create one, but be sure). */
function refuseSymlinkedParents(root, target) {
  let dir = dirname(target);
  while (dir.length > root.length) {
    try {
      if (lstatSync(dir).isSymbolicLink()) throw new UnsafeArchiveError(`Refusing to write through a symlink: ${dir}`);
    } catch (err) {
      if (err instanceof UnsafeArchiveError) throw err;
    }
    dir = dirname(dir);
  }
}
