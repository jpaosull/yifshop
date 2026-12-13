"use server";
// Staff actions on a subscription. Each is a MutationSpec run (role, zod, the Stripe change, the row and the
// audit row in one transaction); emails to the subscriber go after the commit.
import { adminAction } from "@/lib/admin-data/action";
import { getDb } from "@/lib/db";
import { getPaymentGateway } from "@/lib/payments";
import { env } from "@/lib/security/env";
import type { ActionState } from "@/lib/security/validation";
import {
  cancelSubscriptionSpec,
  emailKindFor,
  notifySubscription,
  pauseSubscriptionSpec,
  resumeSubscriptionSpec,
  retryStart,
  retryStartSpec,
  type StaffChangeResult,
  staffChange,
  startSubscription,
} from "@/lib/subscriptions";

type S = ActionState;

const gateway = () => (env.stripeSecretKey() ? getPaymentGateway() : null);

const DONE = { pause: "Paused", resume: "Resumed", cancel: "Cancelled" } as const;

async function emailed(r: StaffChangeResult): Promise<string> {
  const action = r.action as keyof typeof DONE;
  const sent = await notifySubscription({ db: getDb() }, r.id, emailKindFor(r.action));
  return sent
    ? `${DONE[action]}. The customer has been emailed.`
    : `${DONE[action]}, but the email didn't send. See the exceptions queue.`;
}

export async function pauseSubscriptionAction(prev: S, form: FormData): Promise<S> {
  return adminAction(pauseSubscriptionSpec, staffChange("pause", gateway()), emailed)(prev, form);
}
export async function resumeSubscriptionAction(prev: S, form: FormData): Promise<S> {
  return adminAction(resumeSubscriptionSpec, staffChange("resume", gateway()), emailed)(prev, form);
}
export async function cancelSubscriptionAction(prev: S, form: FormData): Promise<S> {
  return adminAction(cancelSubscriptionSpec, staffChange("cancel", gateway()), emailed)(prev, form);
}
export async function retryStartAction(prev: S, form: FormData): Promise<S> {
  return adminAction(retryStartSpec, retryStart, async (r) => {
    const out = await startSubscription({ db: getDb(), gateway: gateway() }, r.id);
    switch (out.outcome) {
      case "started":
        return "Started in Stripe. The customer has been emailed.";
      case "already":
        return "It had already started";
      case "failed":
        return `Stripe refused again: ${out.message}`;
      case "uncertain":
        return `Stripe didn't answer (${out.message}). Try again: it can't be made twice.`;
    }
  })(prev, form);
}
