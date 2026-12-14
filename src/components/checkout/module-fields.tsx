"use client";
// What the checkout form shares with the fields a module adds to it (ShopModule.ui CheckoutFields, rendered
// by the checkout page inside the form): the id prefix for field ids, the server's errors by field name, and
// the form's look. A module's fields post their own names; the server reads them (checkout.argsFromForm).
import { createContext, useContext } from "react";

export type CheckoutFieldsState = {
  /** Prefix every field id with it: `${idPrefix}-${name}`. */
  idPrefix: string;
  /** The server's first error per field name. */
  errors: Record<string, string | undefined>;
  /** Classes for text inputs, so they match the form. */
  controlClass?: string;
  /** Day first (IE, UK, EU) or month first (US), as dates are written in the market. */
  dateOrder: "dmy" | "mdy";
};

export const CheckoutFieldsContext = createContext<CheckoutFieldsState | null>(null);

/** The checkout form's state, for a module's fields. */
export function useCheckoutFields(): CheckoutFieldsState {
  const s = useContext(CheckoutFieldsContext);
  if (!s) throw new Error("A module's checkout fields must be rendered inside the checkout form");
  return s;
}
