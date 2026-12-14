// Gift options per market (src/lib/gifts, docs/returns-gifts-details.md): "This is a gift" at checkout with a
// message, a gift receipt (no prices on the packing slip), and optional gift wrap at a price, taxed at the
// market's standard rate. Off until switched on here. Never offered with age-restricted items or medicines.
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { GIFT_MESSAGE_MAX } from "@/lib/gifts/rules";
import { GIFTS_OFF, listGiftSettings } from "@/lib/gifts/settings";
import { MARKET_CODES, MARKETS } from "@/lib/markets";
import { ActionForm } from "../_components/action-form";
import { Page, Section } from "../_components/ui";
import { saveGiftSettingsAction } from "./actions";

export const instant = false;

export default async function GiftsPage() {
  await requireAdmin("shipping:write");
  const settings = await listGiftSettings(getDb());
  return (
    <Page
      title="Gift options"
      subtitle={`Let customers send an order as a gift, with a message of up to ${GIFT_MESSAGE_MAX} characters and a gift receipt. Not offered when the cart has age-restricted items or medicines.`}
    >
      {MARKET_CODES.map((code) => {
        const m = MARKETS[code];
        const s = settings.get(m.key) ?? GIFTS_OFF;
        return (
          <Section key={m.key} title={m.name}>
            <ActionForm action={saveGiftSettingsAction} submit="Save">
              <input type="hidden" name="market" value={m.key} />
              <FieldGroup>
                <Field orientation="horizontal">
                  {/* Keyed on the saved value: a save re-renders with new defaults, and the box starts afresh. */}
                  <Checkbox
                    key={String(s.enabled)}
                    id={`gift-on-${m.key}`}
                    name="enabled"
                    defaultChecked={s.enabled}
                  />
                  <FieldLabel htmlFor={`gift-on-${m.key}`} className="font-normal">
                    Offer &ldquo;This is a gift&rdquo; at checkout
                  </FieldLabel>
                </Field>
                <Field className="max-w-xs">
                  <FieldLabel htmlFor={`gift-wrap-${m.key}`}>
                    Gift wrap price ({m.currency}, minor units)
                  </FieldLabel>
                  <Input
                    key={String(s.wrapMinor)}
                    id={`gift-wrap-${m.key}`}
                    name="wrapMinor"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    defaultValue={s.wrapMinor ?? ""}
                    placeholder="No gift wrap"
                    className="tabular-nums"
                  />
                  <FieldDescription>
                    {s.wrapMinor === null
                      ? "Empty: no gift wrap. 0: free. 350 is 3.50."
                      : `Now ${s.wrapMinor === 0 ? "free" : displayMinor(s.wrapMinor, m.currency)}, ${m.taxInclusive ? "tax included" : "plus tax"} at the standard rate. Turn it off for a product under Returns and gift wrap.`}
                  </FieldDescription>
                </Field>
              </FieldGroup>
            </ActionForm>
          </Section>
        );
      })}
    </Page>
  );
}
