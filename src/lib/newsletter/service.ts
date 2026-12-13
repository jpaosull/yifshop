// Newsletter consent: sign-up (double opt-in), confirmation, unsubscribe, and a signed-in customer's own
// choice. The current state lives in newsletter_subscribers; every change of consent is also written to the
// append-only newsletter_consent_events, in the same transaction.
//
// Rules:
// - Nobody is subscribed without a clear act by the address's owner: a confirmed email link, or a signed-in
//   customer with a verified address ticking the checkout box or pressing Subscribe. Anyone else (a guest
//   at checkout, the footer form) gets a confirmation email first.
// - The public sign-up never reveals whether an address is known: it answers the same either way.
// - Unsubscribing always works and is idempotent.
import { and, asc, eq, inArray, isNull, lt, ne, type SQL, sql } from "drizzle-orm";
import {
  customers,
  type NewsletterStatus,
  newsletterConsentEvents,
  newsletterSubscribers,
  type StoreExecutor,
} from "@/db";
import { type EmailSender, sendEmail } from "@/lib/auth/email";
import type { MarketKey } from "@/lib/markets";
import { env } from "@/lib/security/env";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { sha256Hex } from "@/lib/security/tokens";
import { confirmSubscriptionEmail, confirmUrl } from "./email";
import type { NewsletterSource } from "./text";
import {
  CONFIRM_TTL_HOURS,
  confirmTokenHash,
  hashIp,
  newConfirmToken,
  verifyUnsubscribeToken,
} from "./tokens";

type Clock = { now?: Date };
type Meta = { ip?: string | null };

const lower = (email: string) => email.trim().toLowerCase();

async function logEvent(
  db: StoreExecutor,
  e: {
    kind: "subscribe_requested" | "subscribed" | "unsubscribed";
    email: string;
    customerId: string | null;
    market: string | null;
    source: NewsletterSource;
    consentText: string | null;
    ip?: string | null;
    now: Date;
  },
): Promise<void> {
  await db.insert(newsletterConsentEvents).values({
    kind: e.kind,
    email: e.email,
    customerId: e.customerId,
    market: e.market,
    source: e.source,
    consentText: e.consentText,
    ipHash: hashIp(e.ip),
    createdAt: e.now,
  });
}

/**
 * Subscribe now, with no confirmation email. Only for a consent given by someone whose address is already
 * proven: a signed-in customer with a verified email that is the address being subscribed. Idempotent: an address that
 * is already subscribed is left as it is and no new event is logged.
 */
export async function subscribeVerified(
  db: StoreExecutor,
  input: {
    email: string;
    customerId: string | null;
    market: MarketKey;
    source: NewsletterSource;
    consentText: string;
  } & Meta &
    Clock,
): Promise<void> {
  const email = lower(input.email);
  const now = input.now ?? new Date();
  await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(newsletterSubscribers)
      .values({
        email,
        customerId: input.customerId,
        status: "subscribed",
        market: input.market,
        source: input.source,
        consentText: input.consentText,
        subscribedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: newsletterSubscribers.email,
        set: {
          status: "subscribed",
          customerId: sql`coalesce(excluded.customer_id, ${newsletterSubscribers.customerId})`,
          market: input.market,
          source: input.source,
          consentText: input.consentText,
          confirmTokenHash: null,
          confirmExpiresAt: null,
          subscribedAt: now,
          unsubscribedAt: null,
          updatedAt: now,
        },
        // Already subscribed: nothing changes, nothing is logged.
        setWhere: ne(newsletterSubscribers.status, "subscribed"),
      })
      .returning({ id: newsletterSubscribers.id });
    if (!row) {
      // Still link the account to an existing subscription made as a guest.
      if (input.customerId) {
        await tx
          .update(newsletterSubscribers)
          .set({ customerId: input.customerId })
          .where(and(eq(newsletterSubscribers.email, email), isNull(newsletterSubscribers.customerId)));
      }
      return;
    }
    await logEvent(tx, {
      kind: "subscribed",
      email,
      customerId: input.customerId,
      market: input.market,
      source: input.source,
      consentText: input.consentText,
      ip: input.ip,
      now,
    });
  });
}

export type CheckoutConsentOutcome = "subscribed" | "pending" | "skipped";

/**
 * The newsletter box at checkout was ticked. Call it inside the order's transaction once the order exists,
 * so the consent rolls back with the order. Placing an order (and offline, even an unpaid one) proves
 * nothing about who owns the address typed in, so:
 *
 * - A signed-in customer whose verified address is the order's email is subscribed at once. This is checked
 *   against the customers table here, never taken from the checkout snapshot.
 * - Anyone else gets double opt-in: a pending sign-up and a subscribe_requested event, written here. The
 *   confirmation email is returned, not sent: the caller sends it with sendNewsletterConfirmation once the
 *   transaction has committed. Already subscribed, or too many confirmations to the address today: skipped.
 */
export async function recordCheckoutConsent(
  db: StoreExecutor,
  input: { email: string; customerId: string | null; market: MarketKey; consentText: string } & Clock,
): Promise<{ outcome: CheckoutConsentOutcome; confirmation: NewsletterConfirmation | null }> {
  const email = lower(input.email);
  let owner: { id: string; verified: boolean } | null = null;
  if (input.customerId) {
    const [c] = await db
      .select({ id: customers.id, email: customers.email, verified: customers.emailVerified })
      .from(customers)
      .where(eq(customers.id, input.customerId))
      .limit(1);
    if (c && lower(c.email) === email) owner = { id: c.id, verified: c.verified };
  }
  if (owner?.verified) {
    await subscribeVerified(db, {
      email,
      customerId: owner.id,
      market: input.market,
      source: "checkout",
      consentText: input.consentText,
      now: input.now,
    });
    return { outcome: "subscribed", confirmation: null };
  }
  const r = await prepareSubscription(db, {
    email,
    market: input.market,
    source: "checkout",
    consentText: input.consentText,
    // Link the account only when the address is the account's own.
    customerId: owner?.id ?? null,
    now: input.now,
  });
  return { outcome: r.result === "sent" ? "pending" : "skipped", confirmation: r.confirmation };
}

export type SignUpResult = "sent" | "skipped";

/** A confirmation email still to be sent: the address and the raw token for its link. */
export type NewsletterConfirmation = { to: string; token: string };

/**
 * Send a double opt-in email. A failure is logged and never thrown: the sign-up stays pending, and asking
 * again sends a new link. Call it outside any database transaction.
 */
export async function sendNewsletterConfirmation(
  confirmation: NewsletterConfirmation | null,
  opts: { sender?: EmailSender; baseUrl?: string } = {},
): Promise<void> {
  if (!confirmation) return;
  try {
    await (opts.sender ?? sendEmail)(
      confirmSubscriptionEmail({
        to: confirmation.to,
        url: confirmUrl(confirmation.token, opts.baseUrl ?? env.baseUrl()),
      }),
    );
  } catch (err) {
    console.error("Newsletter confirmation email failed", err);
  }
}

/**
 * The database half of a double opt-in sign-up: creates or refreshes the pending sign-up and logs the
 * request, and returns the confirmation email to send (null when skipped). Sends nothing, so it can run
 * inside another transaction and the email can go out after commit or after the response. An address that
 * is already subscribed, or that has had too many confirmation emails today, is skipped silently.
 */
export async function prepareSubscription(
  db: StoreExecutor,
  input: {
    email: string;
    market: MarketKey;
    source: NewsletterSource;
    consentText: string;
    customerId?: string | null;
  } & Meta &
    Clock,
): Promise<{ result: SignUpResult; confirmation: NewsletterConfirmation | null }> {
  const skipped = { result: "skipped", confirmation: null } as const;
  const email = lower(input.email);
  const now = input.now ?? new Date();
  const [existing] = await db
    .select({ status: newsletterSubscribers.status })
    .from(newsletterSubscribers)
    .where(eq(newsletterSubscribers.email, email))
    .limit(1);
  if (existing?.status === "subscribed") return skipped;

  // Don't let the form be used to flood someone's inbox from many IPs.
  const perEmail = await rateLimit(db, {
    key: `newsletter:confirm:email:${sha256Hex(email)}`,
    ...RATE_LIMITS.newsletterConfirmPerEmail,
  });
  if (!perEmail.ok) return skipped;

  const { token, hash } = newConfirmToken();
  const expiresAt = new Date(now.getTime() + CONFIRM_TTL_HOURS * 3_600_000);
  const customerId = input.customerId ?? null;
  const written = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(newsletterSubscribers)
      .values({
        email,
        customerId,
        status: "pending",
        market: input.market,
        source: input.source,
        consentText: input.consentText,
        confirmTokenHash: hash,
        confirmExpiresAt: expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: newsletterSubscribers.email,
        set: {
          status: "pending",
          customerId: sql`coalesce(excluded.customer_id, ${newsletterSubscribers.customerId})`,
          market: input.market,
          source: input.source,
          consentText: input.consentText,
          confirmTokenHash: hash,
          confirmExpiresAt: expiresAt,
          updatedAt: now,
        },
        // Subscribed in the meantime: leave it alone.
        setWhere: ne(newsletterSubscribers.status, "subscribed"),
      })
      .returning({ id: newsletterSubscribers.id });
    if (!row) return false;
    await logEvent(tx, {
      kind: "subscribe_requested",
      email,
      customerId,
      market: input.market,
      source: input.source,
      consentText: input.consentText,
      ip: input.ip,
      now,
    });
    return true;
  });
  if (!written) return skipped;
  return { result: "sent", confirmation: { to: email, token } };
}

/**
 * A sign-up made and its confirmation email sent, in one call (prepareSubscription, then
 * sendNewsletterConfirmation). Nothing about the address is revealed: callers must show the same message
 * whatever this returns. A public form should use prepareSubscription and send the email after the response
 * instead, so the response time doesn't depend on whether an email was sent. Rate limit the caller by IP
 * and check Turnstile before calling.
 */
export async function requestSubscription(
  db: StoreExecutor,
  input: Parameters<typeof prepareSubscription>[1],
  opts: { sender?: EmailSender; baseUrl?: string } = {},
): Promise<SignUpResult> {
  const r = await prepareSubscription(db, input);
  await sendNewsletterConfirmation(r.confirmation, opts);
  return r.result;
}

export type ConfirmResult = "confirmed" | "already" | "expired" | "invalid";

/** The link in the confirmation email was used. Subscribes the address and logs the consent. */
export async function confirmSubscription(
  db: StoreExecutor,
  token: string,
  meta: Meta & Clock = {},
): Promise<ConfirmResult> {
  if (!token || token.length > 200) return "invalid";
  const hash = confirmTokenHash(token);
  const now = meta.now ?? new Date();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(newsletterSubscribers)
      .where(eq(newsletterSubscribers.confirmTokenHash, hash))
      .for("update")
      .limit(1);
    if (!row) return "invalid";
    if (row.status !== "pending") return "already";
    if (!row.confirmExpiresAt || row.confirmExpiresAt.getTime() <= now.getTime()) return "expired";
    await tx
      .update(newsletterSubscribers)
      .set({
        status: "subscribed",
        confirmTokenHash: null,
        confirmExpiresAt: null,
        subscribedAt: now,
        unsubscribedAt: null,
        updatedAt: now,
      })
      .where(eq(newsletterSubscribers.id, row.id));
    await logEvent(tx, {
      kind: "subscribed",
      email: row.email,
      customerId: row.customerId,
      market: row.market,
      source: row.source as NewsletterSource,
      consentText: row.consentText,
      ip: meta.ip,
      now,
    });
    return "confirmed";
  });
}

/** Unsubscribe one row (any status). Idempotent: false when it was already unsubscribed. */
async function unsubscribeWhere(
  db: StoreExecutor,
  where: SQL,
  source: NewsletterSource,
  meta: Meta & Clock & { customerId?: string | null },
): Promise<boolean> {
  const now = meta.now ?? new Date();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(newsletterSubscribers)
      .set({
        status: "unsubscribed",
        confirmTokenHash: null,
        confirmExpiresAt: null,
        unsubscribedAt: now,
        updatedAt: now,
      })
      .where(and(where, ne(newsletterSubscribers.status, "unsubscribed")))
      .returning({
        email: newsletterSubscribers.email,
        customerId: newsletterSubscribers.customerId,
        market: newsletterSubscribers.market,
      });
    if (!row) return false;
    await logEvent(tx, {
      kind: "unsubscribed",
      email: row.email,
      customerId: meta.customerId ?? row.customerId,
      market: row.market,
      source,
      consentText: null,
      ip: meta.ip,
      now,
    });
    return true;
  });
}

export type UnsubscribeResult = "unsubscribed" | "invalid";

/**
 * The unsubscribe link (page button or RFC 8058 one-click POST). A valid link always answers
 * "unsubscribed", also when it already was.
 */
export async function unsubscribeByToken(
  db: StoreExecutor,
  token: string,
  opts: Meta & Clock & { source?: "unsubscribe_link" | "one_click"; secret?: string } = {},
): Promise<UnsubscribeResult> {
  const id = verifyUnsubscribeToken(token, opts.secret);
  if (!id) return "invalid";
  const [row] = await db
    .select({ id: newsletterSubscribers.id })
    .from(newsletterSubscribers)
    .where(eq(newsletterSubscribers.id, id))
    .limit(1);
  if (!row) return "invalid";
  await unsubscribeWhere(db, eq(newsletterSubscribers.id, id), opts.source ?? "unsubscribe_link", opts);
  return "unsubscribed";
}

/** Unsubscribe an address (staff acting on a request, or a customer in their account). */
export async function unsubscribeEmail(
  db: StoreExecutor,
  email: string,
  source: NewsletterSource,
  meta: Meta & Clock & { customerId?: string | null } = {},
): Promise<boolean> {
  return unsubscribeWhere(db, eq(newsletterSubscribers.email, lower(email)), source, meta);
}

export type CustomerNewsletter = { status: NewsletterStatus | null; since: Date | null };

/** A signed-in customer's own newsletter choice, looked up by their own (session) email only. */
export async function getCustomerNewsletter(
  db: StoreExecutor,
  customer: { id: string; email: string },
): Promise<CustomerNewsletter> {
  if (!customer.id || !customer.email) throw new Error("customer is required");
  const [row] = await db
    .select({
      status: newsletterSubscribers.status,
      subscribedAt: newsletterSubscribers.subscribedAt,
      unsubscribedAt: newsletterSubscribers.unsubscribedAt,
      createdAt: newsletterSubscribers.createdAt,
    })
    .from(newsletterSubscribers)
    .where(eq(newsletterSubscribers.email, lower(customer.email)))
    .limit(1);
  if (!row) return { status: null, since: null };
  const since =
    row.status === "subscribed"
      ? row.subscribedAt
      : row.status === "unsubscribed"
        ? row.unsubscribedAt
        : row.createdAt;
  return { status: row.status, since };
}

/**
 * A signed-in customer turns the newsletter on or off for their own address. The customer must come from
 * the session, never from the form. A verified address subscribes at once; an unverified one gets a
 * confirmation email first. Returns the resulting status (null: no sign-up was made, e.g. rate limited).
 */
export async function setCustomerNewsletter(
  db: StoreExecutor,
  customer: { id: string; email: string; emailVerified: boolean },
  input: { subscribe: boolean; market: MarketKey; consentText: string } & Meta & Clock,
  opts: { sender?: EmailSender; baseUrl?: string } = {},
): Promise<NewsletterStatus | null> {
  if (!customer.id || !customer.email) throw new Error("customer is required");
  const base = { ip: input.ip, now: input.now };
  if (!input.subscribe) {
    await unsubscribeEmail(db, customer.email, "account", { ...base, customerId: customer.id });
    return "unsubscribed";
  }
  const consent = {
    email: customer.email,
    customerId: customer.id,
    market: input.market,
    source: "account" as const,
    consentText: input.consentText,
    ...base,
  };
  if (customer.emailVerified) {
    await subscribeVerified(db, consent);
    return "subscribed";
  }
  await requestSubscription(db, consent, opts);
  return (await getCustomerNewsletter(db, customer)).status;
}

/**
 * Delete pending sign-ups whose link expired more than `graceDays` ago (data minimisation). The consent log
 * keeps its subscribe_requested rows. At most `limit` per call; the scheduled `cleanup` job repeats it.
 */
export async function purgeExpiredPending(
  db: StoreExecutor,
  opts: { graceDays?: number; limit?: number } & Clock = {},
): Promise<number> {
  const cutoff = new Date((opts.now ?? new Date()).getTime() - (opts.graceDays ?? 30) * 86_400_000);
  const expired = db
    .select({ id: newsletterSubscribers.id })
    .from(newsletterSubscribers)
    .where(
      and(eq(newsletterSubscribers.status, "pending"), lt(newsletterSubscribers.confirmExpiresAt, cutoff)),
    )
    .orderBy(newsletterSubscribers.confirmExpiresAt)
    .limit(opts.limit ?? 1000)
    .for("update", { skipLocked: true });
  const rows = await db
    .delete(newsletterSubscribers)
    .where(inArray(newsletterSubscribers.id, expired))
    .returning({ id: newsletterSubscribers.id });
  return rows.length;
}

/**
 * Everything held about one address's newsletter consent, for a right-of-access export. Pass the account's
 * own email (from the session or the customer row), never one from a request.
 */
export async function newsletterDataForEmail(db: StoreExecutor, email: string) {
  if (!email) throw new Error("email is required");
  const address = lower(email);
  const [current] = await db
    .select({
      status: newsletterSubscribers.status,
      market: newsletterSubscribers.market,
      source: newsletterSubscribers.source,
      consentText: newsletterSubscribers.consentText,
      subscribedAt: newsletterSubscribers.subscribedAt,
      unsubscribedAt: newsletterSubscribers.unsubscribedAt,
      createdAt: newsletterSubscribers.createdAt,
    })
    .from(newsletterSubscribers)
    .where(eq(newsletterSubscribers.email, address))
    .limit(1);
  const history = await db
    .select({
      kind: newsletterConsentEvents.kind,
      market: newsletterConsentEvents.market,
      source: newsletterConsentEvents.source,
      consentText: newsletterConsentEvents.consentText,
      at: newsletterConsentEvents.createdAt,
    })
    .from(newsletterConsentEvents)
    .where(eq(newsletterConsentEvents.email, address))
    .orderBy(asc(newsletterConsentEvents.createdAt), asc(newsletterConsentEvents.id));
  return { current: current ?? null, history };
}
