// The entry age gate's cookie: the age the visitor said they are at least, remembered for 30 days. Only a
// courtesy and a signal of intent: checkout asks for a date of birth whatever the cookie says.
import { shop } from "@/shop.config";

export const AGE_GATE_COOKIE = `${shop.id}-age-ok`;
export const AGE_GATE_DAYS = 30;

/** True when the cookie's value says the visitor confirmed at least `age`. */
export function ageGatePassed(cookieValue: string | undefined | null, age: number): boolean {
  if (!cookieValue || !/^\d{1,2}$/.test(cookieValue)) return false;
  return Number(cookieValue) >= age;
}
