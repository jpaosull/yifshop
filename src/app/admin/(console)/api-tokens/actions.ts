"use server";
import { adminAction } from "@/lib/admin-data/action";
import { createApiToken, createApiTokenSpec, revokeApiToken, revokeApiTokenSpec } from "@/lib/api-tokens";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

// The token itself goes back to the form once (state.data) and is never stored or audited.
const createRun = adminAction(createApiTokenSpec, createApiToken, async (r) => ({
  message: `Token "${r.name}" made. Copy it now: it won't be shown again.`,
  data: { token: r.token, name: r.name },
}));
const revokeRun = adminAction(revokeApiTokenSpec, revokeApiToken, async () => "Token revoked");

export async function createApiTokenAction(prev: S, form: FormData): Promise<S> {
  return createRun(prev, form);
}
export async function revokeApiTokenAction(prev: S, form: FormData): Promise<S> {
  return revokeRun(prev, form);
}
