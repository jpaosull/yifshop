// Text a customer types into a product field (a name to engrave, a gift message) is checked before it is
// accepted. This is a first line only: a small blocklist plus a hook so a better check (a moderation API,
// a human review queue) can be added without touching the cart.

export type TextVerdict = { ok: true } | { ok: false; reason: string };

/** A check over one piece of customer text. Return ok:false to refuse it. */
export type TextFilter = (text: string) => TextVerdict;

/**
 * Words refused anywhere in customer text, matched on whole words after normalising case, accents and
 * common letter swaps (0→o, 1→i, 3→e, 4→a, 5→s, 7→t, @→a, $→s). Kept short on purpose; extend via the
 * admin later. Stored lower-case, ASCII.
 */
const BLOCKLIST = [
  "fuck",
  "fucking",
  "shit",
  "cunt",
  "nigger",
  "nigga",
  "faggot",
  "retard",
  "whore",
  "slut",
  "rape",
  "nazi",
  "heil",
  "kike",
  "spic",
  "paki",
  "tranny",
];

const SWAPS: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
};

/** Lower-case, strip accents, undo letter swaps, collapse separators used to dodge the list (f.u.c.k). */
export function normaliseForFilter(text: string): string {
  const lowered = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[013457@$]/g, (c) => SWAPS[c] ?? c);
  // "f.u.c.k" / "f u c k": join single letters separated by punctuation or spaces.
  return lowered.replace(/\b(?:\p{L}[\s._*-]){2,}\p{L}\b/gu, (m) => m.replace(/[\s._*-]/g, ""));
}

const blocklistFilter: TextFilter = (text) => {
  const words = normaliseForFilter(text).split(/[^\p{L}]+/u);
  return words.some((w) => BLOCKLIST.includes(w)) ? { ok: false, reason: "blocked_word" } : { ok: true };
};

/** Links don't belong in a personalisation and are a common spam vector. */
const linkFilter: TextFilter = (text) =>
  /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|ie|uk|ru|xyz)\b)/i.test(text)
    ? { ok: false, reason: "link" }
    : { ok: true };

const filters: TextFilter[] = [blocklistFilter, linkFilter];

/** Add another check (for example a moderation service). Runs after the built-in ones. */
export function registerTextFilter(filter: TextFilter): () => void {
  filters.push(filter);
  return () => {
    const i = filters.indexOf(filter);
    if (i >= 0) filters.splice(i, 1);
  };
}

export function checkCustomerText(text: string): TextVerdict {
  for (const f of filters) {
    const v = f(text);
    if (!v.ok) return v;
  }
  return { ok: true };
}
