"use client";
import { useActionState, useRef } from "react";
import { Switch } from "@/components/ui/switch";
import type { ActionState } from "@/lib/security/validation";
import { setMarketEnabledAction } from "./actions";

export function MarketToggle({ code, name, enabled }: { code: string; name: string; enabled: boolean }) {
  const [state, action, pending] = useActionState(setMarketEnabledAction, { ok: true } as ActionState);
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form ref={formRef} action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="code" value={code} />
      <input type="hidden" name="enabled" value={enabled ? "false" : "true"} />
      <Switch
        checked={enabled}
        disabled={pending}
        aria-label={`${enabled ? "Close" : "Open"} ${name}`}
        onCheckedChange={() => formRef.current?.requestSubmit()}
      />
      <span className="text-sm">{enabled ? "Open" : "Closed"}</span>
      {!state.ok && state.message ? (
        <span role="alert" className="text-sm text-destructive">
          {state.message}
        </span>
      ) : null}
    </form>
  );
}
