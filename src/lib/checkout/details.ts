// Checkout form fields (email, delivery address, shipping method, discount code), validated with zod.

import { z } from "zod";
import type { PostalAddress } from "@/db";
import { UNPRINTABLE } from "@/lib/cart/limits";
import type { Market } from "@/lib/markets";
import { zEmail } from "@/lib/security/validation";
import { US_STATES } from "./field-rules";

const line = (max: number, label: string) =>
  z
    .string()
    .transform((s) => s.replace(/\s+/g, " ").trim())
    .pipe(
      z
        .string()
        .min(1, `Enter ${label}`)
        .max(max, `Keep ${label} to ${max} characters`)
        .refine((s) => !UNPRINTABLE.test(s), "Contains characters we can't use"),
    );

const optionalLine = (max: number) =>
  z
    .string()
    .optional()
    .transform((s) => s?.replace(/\s+/g, " ").trim() || undefined)
    .pipe(
      z
        .string()
        .max(max)
        .refine((s) => !UNPRINTABLE.test(s), "Contains characters we can't use")
        .optional(),
    );

/**
 * Delivery is restricted to the market's own countries (market.shipTo): IE, GB and US each ship only to
 * themselves; the EU section ships to every member state except Ireland.
 */
export function checkoutDetailsSchema(market: Pick<Market, "key" | "shipTo">) {
  const key = market.key;
  const [first, ...rest] = market.shipTo;
  if (!first) throw new Error(`Market ${key} has no delivery countries`);
  return z
    .object({
      email: zEmail,
      name: line(100, "a name"),
      line1: line(120, "the first address line"),
      line2: optionalLine(120),
      city: line(80, "a town or city"),
      region: optionalLine(80),
      postalCode: key === "IE" ? optionalLine(16) : line(16, key === "US" ? "a ZIP code" : "a postcode"),
      country: z.enum([first, ...rest] as [string, ...string[]], {
        error: "We can't deliver to that country from this part of the shop",
      }),
      phone: optionalLine(32).refine((p) => !p || /^[+\d][\d\s()-]{5,31}$/.test(p), "Check the phone number"),
      shippingMethod: z.string().trim().min(1, "Choose a delivery option").max(32),
      discountCode: optionalLine(64),
      /** The unticked newsletter box. Only its presence counts; the wording stored is always the server's. */
      newsletter: z
        .literal("on")
        .optional()
        .transform((v) => v === "on"),
    })
    .superRefine((v, ctx) => {
      if (key === "US") {
        const st = v.region?.toUpperCase();
        if (!st || !US_STATES.includes(st)) {
          ctx.addIssue({ code: "custom", path: ["region"], message: "Choose a state" });
        }
        if (v.postalCode && !/^\d{5}(-\d{4})?$/.test(v.postalCode)) {
          ctx.addIssue({ code: "custom", path: ["postalCode"], message: "Check the ZIP code" });
        }
      }
    });
}

export type CheckoutDetails = z.output<ReturnType<typeof checkoutDetailsSchema>>;

/**
 * Click and collect: no delivery address, only who collects (name, email, optional phone), the code and the
 * newsletter box. Gives the same shape as checkoutDetailsSchema with the address left empty; the order's
 * country is the collection point's (prepareCheckout).
 */
export function collectionDetailsSchema() {
  return z
    .object({
      email: zEmail,
      name: line(100, "a name"),
      phone: optionalLine(32).refine((p) => !p || /^[+\d][\d\s()-]{5,31}$/.test(p), "Check the phone number"),
      discountCode: optionalLine(64),
      newsletter: z
        .literal("on")
        .optional()
        .transform((v) => v === "on"),
    })
    .transform(
      (v): CheckoutDetails => ({
        ...v,
        line1: "",
        line2: undefined,
        city: "",
        region: undefined,
        postalCode: undefined,
        country: "",
        shippingMethod: "collection",
      }),
    );
}

/** The details schema for how the order arrives. */
export function detailsSchemaFor(market: Pick<Market, "key" | "shipTo">, method: "delivery" | "collection") {
  return method === "collection" ? collectionDetailsSchema() : checkoutDetailsSchema(market);
}

export function toPostalAddress(d: CheckoutDetails): PostalAddress {
  const a: PostalAddress = {
    name: d.name,
    line1: d.line1,
    city: d.city,
    postalCode: d.postalCode ?? "",
    country: d.country,
  };
  if (d.line2) a.line2 = d.line2;
  if (d.region) a.region = d.country === "US" ? d.region.toUpperCase() : d.region;
  if (d.phone) a.phone = d.phone;
  return a;
}
