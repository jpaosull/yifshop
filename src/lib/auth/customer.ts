import "server-only";
import { nextCookies } from "better-auth/next-js";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { getDb } from "@/lib/db";
import { type CustomerAuth, createCustomerAuth } from "./customer-config";

const g = globalThis as unknown as { __shopCustomerAuth?: CustomerAuth };

/** The app's Better Auth instance, created on first use so builds need no secrets. */
export function getCustomerAuth(): CustomerAuth {
  g.__shopCustomerAuth ??= createCustomerAuth({ db: getDb(), extraPlugins: [nextCookies()] });
  return g.__shopCustomerAuth;
}

export type CurrentCustomer = { id: string; email: string; name: string; emailVerified: boolean };

/** The signed-in customer for this request, or null. Deduplicated per request. */
export const getCurrentCustomer = cache(async (): Promise<CurrentCustomer | null> => {
  // Session checks compare against the clock, so they must run at request time, never in a prerender.
  await connection();
  const session = await getCustomerAuth().api.getSession({ headers: await headers() });
  if (!session) return null;
  const u = session.user;
  return { id: u.id, email: u.email, name: u.name, emailVerified: u.emailVerified };
});

/** Use at the top of every customer page and inside every customer server action. */
export async function requireCustomer(returnTo = "/account"): Promise<CurrentCustomer> {
  const c = await getCurrentCustomer();
  if (!c) redirect(`/sign-in?next=${encodeURIComponent(returnTo)}`);
  return c;
}
