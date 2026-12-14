// The installed modules (src/modules/index.ts), and the few helpers core uses to ask all of them at once.
// Core reaches module code only through here: never import from src/modules/<name> in core.
//
// Read lazily (inside functions, never at import time): modules import core, so a top-level read could see
// a module that hasn't finished loading.
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { modules as installed } from "@/modules";
import type { ShopModule } from "./types";

let override: readonly ShopModule[] | null = null;

/** Every installed module, in the order src/modules/index.ts lists them. */
export function shopModules(): readonly ShopModule[] {
  return override ?? installed;
}

/** True when a module with this id is installed. */
export function moduleInstalled(id: string): boolean {
  return shopModules().some((m) => m.id === id);
}

/** True when an installed module owns this order check kind (it names it, or lets staff decide it). */
export function checkKindInstalled(kind: string): boolean {
  return shopModules().some(
    (m) => m.orders?.checkLabels?.[kind] !== undefined || (m.orders?.staffDecides ?? []).includes(kind),
  );
}

/**
 * Tests only: run as if only these modules were installed (null: back to the real list). Used to prove core
 * works, and stays safe, with a module removed.
 */
export function setModulesForTest(list: readonly ShopModule[] | null): void {
  override = list;
}

/** The modules' own product columns, to spread into a select that reads products. */
export function moduleProductColumns(): Record<string, AnyPgColumn> {
  return Object.assign({}, ...shopModules().map((m) => m.productColumns ?? {}));
}

/** The modules' own variant columns, to spread into a select that reads product_variants. */
export function moduleVariantColumns(): Record<string, AnyPgColumn> {
  return Object.assign({}, ...shopModules().map((m) => m.variantColumns ?? {}));
}

/**
 * Core's keyed entries plus each installed module's, refusing (throwing) any key a module repeats: one core
 * already has (a module may never redefine a core permission, scope or section) or one another module has.
 * `what` names the kind of key in the error ("permission").
 */
export function mergeModuleKeys<T>(
  what: string,
  core: Readonly<Record<string, T>>,
  pick: (m: ShopModule) => Readonly<Record<string, T>> | undefined,
): Record<string, T> {
  const out: Record<string, T> = { ...core };
  const from: Record<string, string> = Object.fromEntries(Object.keys(core).map((k) => [k, "core"]));
  for (const m of shopModules()) {
    for (const [key, value] of Object.entries(pick(m) ?? {})) {
      if (Object.hasOwn(from, key)) {
        throw new Error(`Module "${m.id}" defines the ${what} "${key}", which ${from[key]} already has`);
      }
      from[key] = `module "${m.id}"`;
      out[key] = value;
    }
  }
  return out;
}

/** The first non-null answer of the modules, in list order. */
export function firstAnswer<T>(ask: (m: ShopModule) => T | null | undefined): T | null {
  for (const m of shopModules()) {
    const a = ask(m);
    if (a !== null && a !== undefined) return a;
  }
  return null;
}

/** A module's words for one of its codes (an add refused, a cart line's problem), or null. */
export function moduleMessage(kind: "addLine" | "lineProblem", code: string): string | null {
  return firstAnswer((m) => m.messages?.[kind]?.[code]);
}
