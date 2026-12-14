"use server";
// Inventory server actions: stock changes, reorder levels and transfers. Each re-checks the session and
// role, validates with zod and writes its audit row in the same transaction. InventoryError is a UserError,
// so a refused change shows its message in the form.
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import {
  adjustStockAction,
  adjustStockSpec,
  cancelTransferAction,
  cancelTransferSpec,
  countStockAction,
  countStockSpec,
  createTransferAction,
  createTransferSpec,
  receiveTransferAction,
  receiveTransferSpec,
  sendTransferAction,
  sendTransferSpec,
  setHeldBackAction,
  setHeldBackSpec,
  setReorderAction,
  setReorderSpec,
} from "@/lib/inventory/admin";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

const adjustRun = adminAction(adjustStockSpec, adjustStockAction, async () => "Stock adjusted");
const countRun = adminAction(countStockSpec, countStockAction, async () => "Count saved");
const reorderRun = adminAction(setReorderSpec, setReorderAction, async () => "Reorder levels saved");
const holdBackRun = adminAction(setHeldBackSpec, setHeldBackAction, async () => "Held back saved");
const createTransferRun = adminAction(createTransferSpec, createTransferAction, async (t) => {
  redirect(`/admin/inventory/transfers/${t.id}`);
});
const sendRun = adminAction(sendTransferSpec, sendTransferAction, async () => "Transfer sent");
const receiveRun = adminAction(receiveTransferSpec, receiveTransferAction, async () => "Transfer received");
const cancelRun = adminAction(cancelTransferSpec, cancelTransferAction, async () => "Transfer cancelled");

export async function adjustStockFormAction(prev: S, form: FormData): Promise<S> {
  return adjustRun(prev, form);
}
export async function countStockFormAction(prev: S, form: FormData): Promise<S> {
  return countRun(prev, form);
}
export async function setHeldBackFormAction(prev: S, form: FormData): Promise<S> {
  return holdBackRun(prev, form);
}
export async function setReorderFormAction(prev: S, form: FormData): Promise<S> {
  return reorderRun(prev, form);
}
export async function createTransferFormAction(prev: S, form: FormData): Promise<S> {
  return createTransferRun(prev, form);
}
export async function sendTransferFormAction(prev: S, form: FormData): Promise<S> {
  return sendRun(prev, form);
}
export async function cancelTransferFormAction(prev: S, form: FormData): Promise<S> {
  return cancelRun(prev, form);
}

/**
 * Receive a transfer. The form has one `received:<line id>` number per line; those that differ from what was
 * sent become the spec's JSON map (an arrival short of what was sent), the rest default to "all arrived".
 */
export async function receiveTransferFormAction(prev: S, form: FormData): Promise<S> {
  const received: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (!key.startsWith("received:") || typeof value !== "string") continue;
    const id = key.slice("received:".length);
    const sent = form.get(`sent:${id}`);
    if (value.trim() !== "" && value.trim() !== sent) received[id] = value.trim();
  }
  const next = new FormData();
  next.set("transferId", String(form.get("transferId") ?? ""));
  // Non-numeric text stays a string so the spec's validation reports it rather than this wrapper.
  next.set(
    "received",
    JSON.stringify(
      Object.fromEntries(Object.entries(received).map(([k, v]) => [k, /^\d{1,9}$/.test(v) ? Number(v) : v])),
    ),
  );
  return receiveRun(prev, next);
}
