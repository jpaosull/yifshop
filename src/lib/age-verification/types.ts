// The age-verification provider: an outside service that confirms a buyer's age (an ID document check, a
// credit-reference or electoral-roll match, a bank or mobile-operator check). Chosen with
// AGE_VERIFICATION_PROVIDER (src/lib/security/env.ts): "none" (the default: orders go ahead on the date of
// birth and the declaration made at checkout), "fake" (tests and local trials; refused in production), or a
// real adapter's name once one is written.
//
// With a provider, every order with age-restricted items waits in `awaiting_checks` (src/lib/orders/checks.ts)
// until the provider answers. Passed: the order goes on as normal. Failed: it is cancelled, its stock is
// released and it is refunded.
//
// The contract an adapter must keep:
//  1. start: open a check for one order, idempotent on `reference` (asked again with the same reference it
//     returns the same check, never a second one). It may answer at once (a database match) or later (an ID
//     document the customer uploads at `customerUrl`, which the shop emails them).
//  2. status: the check's current state, by the id `start` returned. Called by the `orders` job until it is
//     decided, so a provider without webhooks works unchanged. A provider with webhooks can also call
//     decideCheck (src/lib/orders/checks.ts) from its own signed route.
//  3. Send only what the check needs (name, date of birth, address, email) and nothing else; keep nothing
//     longer than the provider must.
//  Errors: throw; the job tries again on its next run.
import type { PostalAddress } from "@/db";

export type AgeCheckStatus = "pending" | "passed" | "failed";

export type AgeCheckRequest = {
  /** Stable per order: the idempotency key and the provider's reference. */
  reference: string;
  orderNumber: string;
  email: string;
  name: string;
  /** ISO date, as the customer gave it at checkout. */
  birthDate: string;
  address: PostalAddress | null;
  /** The youngest the buyer may be. */
  minimumAge: number;
};

export type AgeCheckAnswer = {
  /** The provider's id for the check. */
  checkId: string;
  status: AgeCheckStatus;
  /** Why it failed (or what is awaited), in the provider's words, for staff. */
  reason?: string | null;
  /** Where the customer completes the check (an ID upload), if they must. https only. */
  customerUrl?: string | null;
};

export interface AgeVerificationProvider {
  /** Lower-case letters and digits; recorded on the order's check. */
  readonly name: string;
  start(req: AgeCheckRequest): Promise<AgeCheckAnswer>;
  status(checkId: string): Promise<AgeCheckAnswer>;
}
