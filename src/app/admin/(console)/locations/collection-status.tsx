// What a location's click and collect looks like to customers right now, and what stops it: the location's
// own conditions, each market's fee, and products with no stock here. Used on the location page and on
// Settings > Click and collect (src/lib/collection/readiness.ts works it out).
import { CircleAlertIcon, CircleCheckIcon, CircleIcon } from "lucide-react";
import type { CollectionReadiness } from "@/lib/collection/readiness";
import { Badge } from "../_components/ui";

/** A one-word status for lists. */
export function CollectionBadge({ r }: { r: Pick<CollectionReadiness, "switchedOn" | "live"> }) {
  if (!r.switchedOn) return <Badge tone="neutral">Off</Badge>;
  return r.live ? (
    <Badge tone="success">Customers can collect</Badge>
  ) : (
    <Badge tone="warning">Not offered</Badge>
  );
}

function Row({ ok, label, fix }: { ok: boolean | null; label: string; fix?: string }) {
  const Icon = ok === null ? CircleIcon : ok ? CircleCheckIcon : CircleAlertIcon;
  return (
    <li className="flex gap-2">
      <Icon
        aria-hidden
        className={`mt-0.5 size-4 shrink-0 ${ok === false ? "text-destructive" : "text-muted-foreground"}`}
      />
      <div className="flex flex-col">
        <span className={ok === false ? "font-medium" : undefined}>
          <span className="sr-only">{ok ? "Done: " : ok === false ? "Missing: " : ""}</span>
          {label}
        </span>
        {fix && ok === false ? <span className="text-xs text-muted-foreground">{fix}</span> : null}
      </div>
    </li>
  );
}

/** The checklist: a tick for what is in place; a warning for what stops checkout offering it. */
export function CollectionChecklist({ r }: { r: CollectionReadiness }) {
  const offered = r.markets.filter((m) => m.offered);
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        {r.live
          ? `Checkout offers “Collect” here in ${offered.map((m) => `${m.name} (${m.detail})`).join(", ")}.`
          : r.switchedOn
            ? "Switched on, but checkout doesn't offer it yet. Fix what's marked below."
            : "Off. Tick “Customers can collect here” below, give a fee for each market, and save."}
      </p>
      <ul className="flex flex-col gap-2">
        {r.checks.map((c) => (
          <Row key={c.label} ok={r.switchedOn || c.ok ? c.ok : null} label={c.label} fix={c.fix} />
        ))}
        {r.markets.map((m) => (
          <Row
            key={m.key}
            ok={m.offered ? true : r.switchedOn && offered.length === 0 ? false : null}
            label={`${m.name}: ${m.offered ? m.detail : `not offered (${m.detail.toLowerCase()})`}`}
          />
        ))}
        {r.missingStock > 0 ? (
          <Row
            ok={r.switchedOn ? false : null}
            label={`${r.missingStock} product option${r.missingStock === 1 ? " has" : "s have"} no stock here`}
            fix="Checkout only offers collection when every item in the cart is in stock here. Count or transfer stock to this location (Stock here)."
          />
        ) : (
          <Row ok label="Stock here for every counted product" />
        )}
      </ul>
    </div>
  );
}
