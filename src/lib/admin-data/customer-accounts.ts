// Adding and editing customer accounts in the admin (for customers who order by phone, email or in person).
// An account is Better Auth's own customers row (tables/auth.ts), so the customer can later sign in with the
// same email through the ordinary sign-in; what the shop keeps beside it (phone, default delivery address,
// staff note) is in customer_profiles (tables/customers.ts). Both are deleted with the account and in its
// data export (customers.ts).
//
// Rules: one account per email, whatever its case; the default address is checked exactly like a checkout
// address for its market; newsletter consent is recorded only when staff tick that the customer asked, and
// even then only starts a double opt-in (the customer confirms from the email); the invitation is off unless
// ticked and contains no sign-in link of its own. Audit rows carry ids and what changed, never the values.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  customerAccounts,
  customerProfiles,
  customerSessions,
  customers,
  type PostalAddress,
  type StoreExecutor,
  type StoreTx,
} from "@/db";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { accountInvitationEmail, type EmailSender, sendEmail } from "@/lib/auth/email";
import { checkoutDetailsSchema, toPostalAddress } from "@/lib/checkout/details";
import { type MarketKey, marketForKey, SHOP_MARKET_KEYS } from "@/lib/markets";
import {
  type NewsletterConfirmation,
  prepareSubscription,
  STAFF_RECORDED_CONSENT_TEXT,
  sendNewsletterConfirmation,
} from "@/lib/newsletter";
import { env } from "@/lib/security/env";
import { zEmail } from "@/lib/security/validation";
import { isUniqueViolation, UserError, zBool, zOptText, zText } from "./form";

/** Phone numbers as checkout takes them. */
export const zPhone = zOptText(32).refine(
  (p) => !p || /^[+\d][\d\s()-]{5,31}$/.test(p),
  "Check the phone number",
);

/** The address fields of the customer form, all optional: an address is saved only when one is typed in. */
const addressFields = {
  addressMarket: z
    .string()
    .optional()
    .transform((v) => (v ? v.toUpperCase() : undefined))
    .pipe(z.enum(SHOP_MARKET_KEYS as [MarketKey, ...MarketKey[]]).optional()),
  line1: zOptText(200),
  line2: zOptText(200),
  city: zOptText(200),
  region: zOptText(200),
  postalCode: zOptText(32),
  country: zOptText(2),
};

type AddressInput = {
  name: string;
  phone?: string;
  addressMarket?: MarketKey;
  line1?: string;
  line2?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
};

/**
 * The default address, checked like a checkout address for its market (delivery countries, postcode, US
 * state), or null when none was typed. Throws a UserError naming the first problem.
 */
export function defaultAddressFrom(v: AddressInput): { address: PostalAddress; market: MarketKey } | null {
  if (!v.line1 && !v.line2 && !v.city && !v.postalCode && !v.region) return null;
  const market = v.addressMarket ? marketForKey(v.addressMarket) : null;
  if (!market) throw new UserError("Choose which market the address is in");
  const r = checkoutDetailsSchema(market).safeParse({
    email: "address@example.invalid",
    name: v.name,
    line1: v.line1 ?? "",
    line2: v.line2,
    city: v.city ?? "",
    region: v.region,
    postalCode: v.postalCode ?? "",
    country: (v.country ?? (market.shipTo.length === 1 ? market.shipTo[0] : "")).toUpperCase(),
    phone: v.phone,
    shippingMethod: "address",
  });
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new UserError(`Address: ${issue?.message ?? "check the address"}`);
  }
  return { address: toPostalAddress(r.data), market: market.key };
}

/** True when another account already has this email, in any case. */
async function emailTaken(tx: StoreExecutor, email: string, exceptId?: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(sql`lower(${customers.email}) = ${email.toLowerCase()}`)
    .limit(2);
  return row !== undefined && row.id !== exceptId;
}

/** True when the customer has ever signed in: a session, or a linked sign-in provider. */
async function hasSignedIn(tx: StoreExecutor, customerId: string): Promise<boolean> {
  const [row] = await tx.execute<{ yes: boolean }>(
    sql`select exists (select 1 from ${customerSessions} where ${customerSessions.userId} = ${customerId})
      or exists (select 1 from ${customerAccounts} where ${customerAccounts.userId} = ${customerId}) as yes`,
  );
  return Boolean(row?.yes);
}

/** Serialise account writes for one address, so two staff adding the same email can't both succeed. */
async function lockEmail(tx: StoreTx, email: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`customer-email:${email.toLowerCase()}`}))`);
}

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: { id: string }; input: z.output<S> };

// ---------- Add ----------

export const createCustomerSpec = {
  action: "customer.create",
  permission: "customers:create",
  input: z.object({
    name: zText(100),
    email: zEmail,
    phone: zPhone,
    ...addressFields,
    staffNote: zOptText(2000),
    /** "The customer asked to be subscribed": the only way a consent is recorded here. */
    newsletterAsked: zBool,
    /** "Email them an invitation to set up their account": off unless ticked. */
    invite: zBool,
  }),
} satisfies MutationSpec<z.ZodType>;

export type CreatedCustomer = {
  id: string;
  email: string;
  name: string;
  invite: boolean;
  newsletter: NewsletterConfirmation | null;
};

export async function createCustomer({
  tx,
  admin,
  input,
}: Ctx<typeof createCustomerSpec.input>): Promise<MutationOutcome<CreatedCustomer>> {
  const address = defaultAddressFrom(input);
  await lockEmail(tx, input.email);
  if (await emailTaken(tx, input.email)) {
    throw new UserError("There is already a customer with that email. Open their page instead");
  }
  const id = randomUUID();
  const now = new Date();
  try {
    await tx.insert(customers).values({
      id,
      name: input.name,
      email: input.email,
      // Staff typing an address proves nothing: it is verified when the customer first signs in with it.
      emailVerified: false,
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) {
    // The customer signed up on the website with this address at the same moment (Better Auth doesn't
    // take the lock above).
    if (isUniqueViolation(err)) {
      throw new UserError("There is already a customer with that email. Open their page instead");
    }
    throw err;
  }
  await tx.insert(customerProfiles).values({
    customerId: id,
    phone: input.phone ?? null,
    defaultAddress: address?.address ?? null,
    addressMarket: address?.market ?? null,
    staffNote: input.staffNote ?? null,
    createdByAdminId: admin.id,
    createdAt: now,
    updatedAt: now,
  });
  let newsletter: NewsletterConfirmation | null = null;
  if (input.newsletterAsked) {
    const r = await prepareSubscription(tx, {
      email: input.email,
      customerId: id,
      market: address?.market ?? SHOP_MARKET_KEYS[0]!,
      source: "staff_recorded",
      consentText: STAFF_RECORDED_CONSENT_TEXT,
      now,
    });
    newsletter = r.confirmation;
  }
  return {
    target: { type: "customer", id },
    // What was set, never the values (personal data stays out of the audit log).
    after: {
      phone: Boolean(input.phone),
      defaultAddress: Boolean(address),
      staffNote: Boolean(input.staffNote),
      newsletter: input.newsletterAsked ? (newsletter ? "confirmation_sent" : "skipped") : "not_asked",
      invited: input.invite,
    },
    result: { id, email: input.email, name: input.name, invite: input.invite, newsletter },
  };
}

/**
 * After the account has committed: the newsletter confirmation (double opt-in) and, if ticked, the
 * invitation. A failed email is logged and never undoes the account. Returns what to tell staff.
 */
export async function afterCustomerCreated(
  created: CreatedCustomer,
  opts: { sender?: EmailSender; baseUrl?: string } = {},
): Promise<string> {
  const sender = opts.sender ?? sendEmail;
  await sendNewsletterConfirmation(created.newsletter, { sender, baseUrl: opts.baseUrl });
  const notes = ["Customer added"];
  if (created.invite) {
    try {
      await sender(
        accountInvitationEmail({
          to: created.email,
          name: created.name,
          signInUrl: new URL("/sign-in", opts.baseUrl ?? env.baseUrl()).toString(),
        }),
      );
      notes.push("invitation emailed");
    } catch (err) {
      console.error("Customer invitation email failed", err);
      notes.push("the invitation email could not be sent");
    }
  }
  if (created.newsletter) notes.push("newsletter confirmation emailed");
  return `${notes.join(", ")}.`;
}

// ---------- Edit ----------

export const updateCustomerSpec = {
  action: "customer.update",
  permission: "customers:update",
  input: z.object({
    customerId: z.string().trim().min(1).max(100),
    name: zText(100),
    email: zEmail,
    phone: zPhone,
    ...addressFields,
    staffNote: zOptText(2000),
    newsletterAsked: zBool,
  }),
} satisfies MutationSpec<z.ZodType>;

export async function updateCustomer({
  tx,
  input,
}: Ctx<typeof updateCustomerSpec.input>): Promise<
  MutationOutcome<{ newsletter: NewsletterConfirmation | null }>
> {
  const [c] = await tx
    .select({
      id: customers.id,
      name: customers.name,
      email: customers.email,
      verified: customers.emailVerified,
    })
    .from(customers)
    .where(eq(customers.id, input.customerId))
    .for("update");
  if (!c) throw new UserError("Customer not found");
  const [p] = await tx.select().from(customerProfiles).where(eq(customerProfiles.customerId, c.id));
  const address = defaultAddressFrom(input);
  const emailChanged = input.email !== c.email.toLowerCase();
  if (emailChanged) {
    // Once the customer has signed in with their address it is theirs: changing it here would hand their
    // account (and its orders) to whoever reads the new address. A session or a linked sign-in (Google,
    // Apple) counts as signed in even if the address isn't marked verified.
    if (c.verified || (await hasSignedIn(tx, c.id))) {
      throw new UserError(
        "The customer has signed in with this email, so only they can change it. Ask them to contact you from the new address",
      );
    }
    await lockEmail(tx, input.email);
    if (await emailTaken(tx, input.email, c.id)) {
      throw new UserError("There is already a customer with that email");
    }
  }
  const now = new Date();
  await tx
    .update(customers)
    .set({ name: input.name, email: emailChanged ? input.email : c.email, updatedAt: now })
    .where(eq(customers.id, c.id));
  const values = {
    phone: input.phone ?? null,
    defaultAddress: address?.address ?? null,
    addressMarket: address?.market ?? null,
    staffNote: input.staffNote ?? null,
    updatedAt: now,
  };
  await tx
    .insert(customerProfiles)
    .values({ customerId: c.id, ...values, createdAt: now })
    .onConflictDoUpdate({ target: customerProfiles.customerId, set: values });
  let newsletter: NewsletterConfirmation | null = null;
  if (input.newsletterAsked) {
    const r = await prepareSubscription(tx, {
      email: emailChanged ? input.email : c.email,
      customerId: c.id,
      market: address?.market ?? (p?.addressMarket as MarketKey | null) ?? SHOP_MARKET_KEYS[0]!,
      source: "staff_recorded",
      consentText: STAFF_RECORDED_CONSENT_TEXT,
      now,
    });
    newsletter = r.confirmation;
  }
  // Which fields changed, never their values.
  const changed = [
    input.name !== c.name ? "name" : null,
    emailChanged ? "email" : null,
    (input.phone ?? null) !== (p?.phone ?? null) ? "phone" : null,
    JSON.stringify(address?.address ?? null) !== JSON.stringify(p?.defaultAddress ?? null)
      ? "defaultAddress"
      : null,
    (input.staffNote ?? null) !== (p?.staffNote ?? null) ? "staffNote" : null,
  ].filter((x): x is string => x !== null);
  return {
    target: { type: "customer", id: c.id },
    after: {
      changed,
      ...(input.newsletterAsked ? { newsletter: newsletter ? "confirmation_sent" : "skipped" } : {}),
    },
    result: { newsletter },
  };
}

/** After an edit has committed: the newsletter confirmation, if staff recorded a request. True when sent. */
export async function sendNewsletterConfirmationAfterUpdate(
  r: { newsletter: NewsletterConfirmation | null },
  opts: { sender?: EmailSender; baseUrl?: string } = {},
): Promise<boolean> {
  if (!r.newsletter) return false;
  await sendNewsletterConfirmation(r.newsletter, opts);
  return true;
}

/** The profile shown and edited on the customer page (null fields when nothing was saved). */
export async function getCustomerProfile(db: StoreExecutor, customerId: string) {
  const [p] = await db
    .select({
      phone: customerProfiles.phone,
      defaultAddress: customerProfiles.defaultAddress,
      addressMarket: customerProfiles.addressMarket,
      staffNote: customerProfiles.staffNote,
      createdByAdminId: customerProfiles.createdByAdminId,
    })
    .from(customerProfiles)
    .where(eq(customerProfiles.customerId, customerId));
  return (
    p ?? { phone: null, defaultAddress: null, addressMarket: null, staffNote: null, createdByAdminId: null }
  );
}
