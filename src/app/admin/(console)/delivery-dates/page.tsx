// Delivery and collection dates (docs/delivery-dates.md): per market and per method, whether checkout asks
// for a date, the days open, closed dates, the cut-off time, notice, how far ahead, daily capacity and time
// slots. Everything starts off: an existing shop behaves as before until a market's dates are switched on.
import Link from "next/link";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { FulfilmentMethod } from "@/db";
import { requireAdmin } from "@/lib/auth/admin/session";
import { listCollectionPoints } from "@/lib/collection/points";
import { getDb } from "@/lib/db";
import { MARKETS, type MarketKey, SHOP_MARKET_KEYS } from "@/lib/markets";
import { listSlots, loadSchedule } from "@/lib/scheduling/data";
import { WEEKDAY_NAMES } from "@/lib/scheduling/time";
import { shop } from "@/shop.config";
import { ActionForm } from "../_components/action-form";
import { Badge, Page, Section } from "../_components/ui";
import { OptionSelect } from "../catalogue/option-select";
import { saveScheduleFormAction, saveSlotFormAction } from "./actions";

export const instant = false;

const METHOD_TITLE: Record<FulfilmentMethod, string> = { delivery: "Delivery", collection: "Collection" };
const CHOICE_LABEL = { off: "Not offered", optional: "Optional", required: "Required" } as const;
/** Monday first, as people read a week. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

type Slot = Awaited<ReturnType<typeof listSlots>>[number];

function SlotForm({
  market,
  method,
  slot,
  active,
}: {
  market: MarketKey;
  method: FulfilmentMethod;
  slot: Slot | null;
  active?: boolean;
}) {
  const k = `${market}-${method}-${slot?.id ?? "new"}`;
  return (
    <ActionForm action={saveSlotFormAction} submit={slot ? "Save slot" : "Add slot"}>
      {slot ? <input type="hidden" name="id" value={slot.id} /> : null}
      <input type="hidden" name="market" value={market} />
      <input type="hidden" name="method" value={method} />
      <FieldGroup className="grid gap-3 sm:grid-cols-4">
        <Field>
          <FieldLabel htmlFor={`start-${k}`}>From</FieldLabel>
          <Input
            id={`start-${k}`}
            name="startTime"
            type="time"
            defaultValue={slot?.startTime ?? ""}
            required
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`end-${k}`}>To</FieldLabel>
          <Input id={`end-${k}`} name="endTime" type="time" defaultValue={slot?.endTime ?? ""} required />
        </Field>
        <Field>
          <FieldLabel htmlFor={`limit-${k}`}>Most orders</FieldLabel>
          <Input
            id={`limit-${k}`}
            name="orderLimit"
            inputMode="numeric"
            defaultValue={slot?.orderLimit ?? ""}
            placeholder="No limit"
          />
        </Field>
        <Field orientation="horizontal" className="self-end pb-2">
          <Checkbox id={`active-${k}`} name="active" defaultChecked={active ?? true} />
          <FieldLabel htmlFor={`active-${k}`}>Offered</FieldLabel>
        </Field>
      </FieldGroup>
    </ActionForm>
  );
}

async function MethodSection({ market, method }: { market: MarketKey; method: FulfilmentMethod }) {
  const db = getDb();
  const { settings: s, slots } = await loadSchedule(db, market, method);
  // Slots switched off are listed too, so they can be switched back on.
  const allSlots = await listSlots(db, market, method);
  const k = `${market}-${method}`;
  const what = method === "collection" ? "collection" : "delivery";
  return (
    <Section
      title={METHOD_TITLE[method]}
      description={
        s.dateChoice === "off"
          ? `Customers don't choose a ${what} date.`
          : `Customers ${s.dateChoice === "required" ? "must" : "may"} choose a ${what} date${slots.length > 0 ? " and time" : ""}.`
      }
      action={
        <Badge tone={s.dateChoice === "off" ? "neutral" : "success"}>{CHOICE_LABEL[s.dateChoice]}</Badge>
      }
    >
      <div className="flex flex-col gap-6">
        <ActionForm action={saveScheduleFormAction} submit="Save dates">
          <input type="hidden" name="market" value={market} />
          <input type="hidden" name="method" value={method} />
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`choice-${k}`}>Date at checkout</FieldLabel>
              <OptionSelect
                id={`choice-${k}`}
                name="dateChoice"
                defaultValue={s.dateChoice}
                options={[
                  { value: "off", label: "Not offered" },
                  { value: "optional", label: "Optional: customers may choose a date" },
                  { value: "required", label: "Required: customers must choose a date" },
                ]}
              />
              <FieldDescription>
                Never offered for subscriptions, pre-orders or items on backorder: those go out when they are
                ready.
              </FieldDescription>
            </Field>
            <FieldSet>
              <FieldLegend variant="label">
                Days {method === "collection" ? "open for collection" : "you deliver"}
              </FieldLegend>
              <div className="flex flex-wrap gap-4">
                {WEEK.map((d) => (
                  <Field key={d} orientation="horizontal" className="w-auto">
                    <Checkbox
                      id={`day-${k}-${d}`}
                      name="openDays"
                      value={String(d)}
                      defaultChecked={s.openDays.includes(d)}
                    />
                    <FieldLabel htmlFor={`day-${k}-${d}`}>{WEEKDAY_NAMES[d]?.slice(0, 3)}</FieldLabel>
                  </Field>
                ))}
              </div>
            </FieldSet>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={`notice-${k}`}>Days&apos; notice</FieldLabel>
                <Input
                  id={`notice-${k}`}
                  name="minNoticeDays"
                  inputMode="numeric"
                  defaultValue={s.minNoticeDays}
                  required
                  className="w-24 tabular-nums"
                />
                <FieldDescription>
                  0 offers today, 1 tomorrow. A product can need more (its own notice); the longest in the
                  cart wins.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={`cutoff-${k}`}>Cut-off time</FieldLabel>
                <Input
                  id={`cutoff-${k}`}
                  name="cutoffTime"
                  type="time"
                  defaultValue={s.cutoffTime ?? ""}
                  className="w-32"
                />
                <FieldDescription>
                  After this time ({shop.timeZone}) the earliest date moves a day later: &ldquo;order by 14:00
                  for tomorrow&rdquo;. Blank: no cut-off.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={`ahead-${k}`}>Book up to (days ahead)</FieldLabel>
                <Input
                  id={`ahead-${k}`}
                  name="maxAheadDays"
                  inputMode="numeric"
                  defaultValue={s.maxAheadDays}
                  required
                  className="w-24 tabular-nums"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`daily-${k}`}>Most orders a day</FieldLabel>
                <Input
                  id={`daily-${k}`}
                  name="dailyOrderLimit"
                  inputMode="numeric"
                  defaultValue={s.dailyOrderLimit ?? ""}
                  placeholder="No limit"
                  className="w-32 tabular-nums"
                />
                <FieldDescription>Full days disappear from the date picker.</FieldDescription>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor={`closed-${k}`}>Closed dates</FieldLabel>
              <Textarea
                id={`closed-${k}`}
                name="closedDates"
                rows={3}
                defaultValue={s.closedDates.join("\n")}
                placeholder="2026-12-25"
                className="font-mono"
              />
              <FieldDescription>Holidays and days off, one per line as YYYY-MM-DD.</FieldDescription>
            </Field>
          </FieldGroup>
        </ActionForm>
        <div className="flex flex-col gap-4 border-t pt-4">
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold">Time slots</h3>
            <p className="text-sm text-muted-foreground">
              Optional. With slots, a customer choosing a date also chooses a time. A slot can have its own
              most orders a day. Switch a slot off rather than deleting it.
            </p>
          </div>
          {allSlots.map((slot) => (
            <SlotForm key={slot.id} market={market} method={method} slot={slot} active={slot.active} />
          ))}
          <SlotForm market={market} method={method} slot={null} />
        </div>
      </div>
    </Section>
  );
}

export default async function DeliveryDatesPage() {
  await requireAdmin("shipping:write");
  const db = getDb();
  const markets = SHOP_MARKET_KEYS.map((key) => Object.values(MARKETS).find((m) => m.key === key)).filter(
    (m) => m !== undefined,
  );
  const points = await Promise.all(markets.map((m) => listCollectionPoints(db, m)));
  return (
    <Page
      title="Delivery dates"
      width="wide"
      subtitle={`Let customers choose the day (and time) their order is delivered or collected. Times are in the shop's time zone, ${shop.timeZone}. Products can need more notice, or be limited per day, on their own page.`}
    >
      <p className="text-sm text-muted-foreground">
        Choose where customers collect from under{" "}
        <Link href="/admin/collection" className="underline underline-offset-4">
          Click and collect
        </Link>
        . See the{" "}
        <Link href="/admin/due" className="underline underline-offset-4">
          orders due
        </Link>{" "}
        by day.
      </p>
      {markets.map((m, i) => (
        <div key={m.key} className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">{m.name}</h2>
          <MethodSection market={m.key} method="delivery" />
          {(points[i]?.length ?? 0) > 0 ? (
            <MethodSection market={m.key} method="collection" />
          ) : (
            <Section title="Collection">
              <p className="text-sm text-muted-foreground">
                No location takes collection orders in {m.name} yet. Set one up under{" "}
                <Link href="/admin/collection" className="underline underline-offset-4">
                  Click and collect
                </Link>
                , with a fee for {m.name}, to set collection dates here.
              </p>
            </Section>
          )}
        </div>
      ))}
    </Page>
  );
}
