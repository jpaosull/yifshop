// Command line parsing for create-yifshop. Pure: no I/O.

export const DEFAULT_TEMPLATE = "jpaosull/yifshop";
export const DEFAULT_DIR = "my-shop";

export const USAGE = `Usage: npx create-yifshop [folder] [options]

Creates a new Yifshop online shop in <folder> (default: ${DEFAULT_DIR}).

Options:
  --yes, -y             accept every default and ask nothing
  --no-install          don't run pnpm install (or set up the database)
  --no-git              don't run git init or make a first commit
  --template <owner/repo>  start from a fork instead of ${DEFAULT_TEMPLATE}
  --ref <tag|branch>    use this tag or branch instead of the latest release
  --help, -h            show this help
  --version, -v         show the version

Example: npx create-yifshop my-shop`;

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF_RE = /^[A-Za-z0-9_.\-/]+$/;

/** @returns {{ok: true, options: object} | {ok: false, error: string}} */
export function parseArgs(argv) {
  const options = {
    dir: undefined,
    yes: false,
    install: true,
    git: true,
    template: DEFAULT_TEMPLATE,
    ref: undefined,
    help: false,
    version: false,
  };
  const args = [...argv];
  while (args.length > 0) {
    const arg = args.shift();
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? splitOnce(arg, "=") : [arg, undefined];
    const value = (name) => {
      const v = inline ?? args.shift();
      if (v === undefined || v.startsWith("-")) throw new Error(`${name} needs a value.`);
      return v;
    };
    try {
      switch (flag) {
        case "--yes":
        case "-y":
          options.yes = true;
          break;
        case "--no-install":
          options.install = false;
          break;
        case "--no-git":
          options.git = false;
          break;
        case "--template":
          options.template = value("--template");
          break;
        case "--ref":
          options.ref = value("--ref");
          break;
        case "--help":
        case "-h":
          options.help = true;
          break;
        case "--version":
        case "-v":
          options.version = true;
          break;
        default:
          if (arg.startsWith("-")) return { ok: false, error: `Unknown option ${arg}.` };
          if (options.dir !== undefined) return { ok: false, error: `Unexpected argument ${arg}.` };
          options.dir = arg;
      }
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  if (!REPO_RE.test(options.template)) {
    return { ok: false, error: `--template must look like owner/repo, not "${options.template}".` };
  }
  if (options.ref !== undefined && (!REF_RE.test(options.ref) || options.ref.split("/").includes(".."))) {
    return { ok: false, error: `--ref "${options.ref}" is not a valid tag or branch name.` };
  }
  return { ok: true, options };
}

function splitOnce(s, sep) {
  const i = s.indexOf(sep);
  return [s.slice(0, i), s.slice(i + 1)];
}
