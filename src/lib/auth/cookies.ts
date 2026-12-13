// Names of the sign-in cookies, built from the shop's id so two shops on one machine (or one parent
// domain) never read each other's. Pure: also used by src/proxy.ts, which runs before every page.
import { shop } from "@/shop.config";

/** Better Auth's cookie prefix for customer sessions. */
export const CUSTOMER_COOKIE_PREFIX = shop.id;

/** The customer session cookie, as Better Auth names it over http and over https. */
export const CUSTOMER_SESSION_COOKIES = [
  `${CUSTOMER_COOKIE_PREFIX}.session_token`,
  `__Secure-${CUSTOMER_COOKIE_PREFIX}.session_token`,
] as const;

/**
 * The admin session cookie. Separate from the customer cookies. In production the __Host- prefix pins it
 * to this exact host over HTTPS with Path=/.
 */
export function adminCookieNameFor(isProd: boolean): string {
  return isProd ? `__Host-${shop.id}-admin` : `${shop.id}-admin`;
}
