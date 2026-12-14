// Who is buying, for limits over time: the medicine limits (src/modules/pharmacy) and the purchase limits per
// customer (src/lib/selling). An account is matched by its id; anyone (guest or not) is also matched by a key
// of their normalised email and one of their normalised delivery address, so checking out twice as a guest,
// or with "name+1@" for an address, doesn't get round a limit. The keys are one-way hashes kept on the order
// (orders.buyer_email_key / buyer_address_key, and the medicine_* pair for medicine orders).
//
// The hashes keep their "medicine-" prefix: keys stored before this module was shared still match.
import type { PostalAddress } from "@/db";
import { sha256Hex } from "@/lib/security/tokens";

/** Lower-case, no "+tag", and for Gmail no dots (they reach the same inbox). */
export function normaliseEmail(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  local = local.split("+")[0] ?? local;
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replaceAll(".", "");
  return `${local}@${domain}`;
}

const squash = (s: string | undefined) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    // Letters and digits of any script: an address written in Greek or Cyrillic keeps what identifies it.
    .replace(/[^\p{L}\p{N}]/gu, "");

/**
 * The delivery address reduced to what identifies the place: country, postcode and first line (letters
 * and digits only), else the town when there is no postcode. Names and second lines are left out, so
 * "Flat 2" or a different name at the same door still matches.
 */
export function normaliseAddress(
  a: Pick<PostalAddress, "country" | "postalCode" | "line1" | "city">,
): string {
  const country = squash(a.country);
  const postcode = squash(a.postalCode);
  return [country, postcode || squash(a.city), squash(a.line1)].join("|");
}

export const emailKey = (email: string) => sha256Hex(`medicine-email:${normaliseEmail(email)}`);
/**
 * Null when the first line has nothing to match on (only punctuation or spaces): such addresses would
 * otherwise all share one key per postcode and limit strangers together.
 */
export const addressKey = (a: Parameters<typeof normaliseAddress>[0]): string | null =>
  squash(a.line1) === "" ? null : sha256Hex(`medicine-address:${normaliseAddress(a)}`);

/** What a buyer is matched by. Each part is optional: the cart page may not know the email yet. */
export type BuyerIdentity = { customerId: string | null; emailKey: string | null; addressKey: string | null };

export function buyerIdentity(i: {
  customerId?: string | null;
  email?: string | null;
  address?: Parameters<typeof normaliseAddress>[0] | null;
}): BuyerIdentity {
  const address = i.address && (i.address.line1 || i.address.postalCode) ? i.address : null;
  return {
    customerId: i.customerId ?? null,
    emailKey: i.email ? emailKey(i.email) : null,
    addressKey: address ? addressKey(address) : null,
  };
}

export const identityKnown = (b: BuyerIdentity) => Boolean(b.customerId || b.emailKey || b.addressKey);
