// Personal data modules keep on orders (a date of birth, health answers): in the customer's export, and
// erased with their account or, for a guest, by email (src/lib/orders/erasure.ts decides which orders).
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { StoreExecutor } from "@/db";
import type { ErasureCountKeys } from "./extensions";
import { shopModules } from "./registry";

/** Order columns the modules add to a customer's export of their orders. */
export function moduleOrderExportColumns(): Record<string, AnyPgColumn> {
  return Object.assign({}, ...shopModules().map((m) => m.personalData?.orderColumns ?? {}));
}

/** What the modules add to a customer's export (only keys with data). */
export async function moduleExportData(
  db: StoreExecutor,
  customerId: string,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const m of shopModules()) Object.assign(out, await m.personalData?.export?.(db, customerId));
  return out;
}

/** How many of each kind the modules erased (`birthDates`, `healthAnswers`). */
export type ModuleErasureCounts = Record<keyof ErasureCountKeys, number>;

/** Erase what each module keeps on these orders and payments. */
export async function eraseModuleData(
  tx: StoreExecutor,
  where: { orders: SQL; payments: SQL },
): Promise<ModuleErasureCounts> {
  const out: Record<string, number> = {};
  for (const m of shopModules()) Object.assign(out, await m.personalData?.erase?.(tx, where));
  return out as ModuleErasureCounts;
}

/** "2 date(s) of birth, 1 set(s) of health answers": every module count, in words (zeros too). */
export function erasedInWords(counts: Record<string, number>): string[] {
  return shopModules().flatMap((m) =>
    Object.entries(m.personalData?.erasedLabels ?? {}).map(([k, label]) => `${counts[k] ?? 0} ${label}`),
  );
}
