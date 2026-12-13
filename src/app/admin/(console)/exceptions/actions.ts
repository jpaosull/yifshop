"use server";
import { adminAction } from "@/lib/admin-data/action";
import {
  assignException,
  assignExceptionSpec,
  resolveException,
  resolveExceptionSpec,
} from "@/lib/admin-data/exceptions";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

const assignRun = adminAction(assignExceptionSpec, assignException);
const resolveRun = adminAction(resolveExceptionSpec, resolveException);

export async function assignExceptionAction(prev: S, form: FormData): Promise<S> {
  return assignRun(prev, form);
}
export async function resolveExceptionAction(prev: S, form: FormData): Promise<S> {
  return resolveRun(prev, form);
}
