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
