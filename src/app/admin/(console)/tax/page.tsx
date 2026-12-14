import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { products } from "@/db";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { isEuCountry, MARKET_CODES, MARKETS } from "@/lib/markets";
import { listRateOverrides, listTaxRegistrations } from "@/lib/tax/admin";
import { TAX_CLASSES, type TaxLineClass, taxClassLabel, toTaxClass } from "@/lib/tax/classes";
import { loadTaxContext } from "@/lib/tax/context";
import { euCrossBorderSales } from "@/lib/tax/eu-oss";
import {
  type CountryTax,
  countryList,
  countryName,
  countryTaxes,
  explainScheme,
  headline,
  ossProgress,
  type TaxTodo,
  taxTodos,
} from "@/lib/tax/explain";
import { answerFor } from "@/lib/tax/position";
import {
  hasRates,
  OSS_THRESHOLD_EUR_MINOR,
  percent,
  RATES_CONFIRMED_BY_ACCOUNTANT,
  rateFor,
} from "@/lib/tax/rates";
import { type TaxReference, taxReferences } from "@/lib/tax/references";
import { usNexusReport } from "@/lib/tax/us-nexus";
import { ActionForm } from "../_components/action-form";
import { Badge, type BadgeTone, Page, Section } from "../_components/ui";
import { OptionSelect } from "../catalogue/option-select";
import { removeRateOverrideAction, saveRateOverrideAction } from "./actions";
import { RegistrationQuestion } from "./registration-question";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

const URGENCY: Record<TaxTodo["urgency"], { tone: BadgeTone; label: string }> = {
  now: { tone: "critical", label: "Do this now" },
  soon: { tone: "warning", label: "Coming up" },
  know: { tone: "info", label: "Good to know" },
};

const euros = (minor: number) =>
  new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(
    Math.floor(minor / 100),
  );

/** Countries taxed the same way, shown as one row. */
function groupCountries(all: CountryTax[]) {
  const groups = new Map<string, CountryTax[]>();
  for (const t of all) {
    // Countries charged the same thing for the same reason share a row. Under the One Stop Shop every
    // country has its own rate but one reason, so they share a row too and the rates are listed inside it.
    const key =
      t.position.scheme === "oss_destination"
        ? t.position.scheme
        : [
            t.position.scheme,
            t.position.rateCountry ?? "",
            t.rates.map((r) => `${r.taxClass}:${r.rateBp}:${r.source}`).join(","),
            t.position.scheme === "local" ? t.country : "",
          ].join("|");
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return [...groups.values()];
}

/** "Germany: 19%. Printed books: 7%." for the list of rates under the One Stop Shop. */
function rateLine(t: CountryTax): string {
  const name = countryName(t.country);
  const parts = t.rates.map((r) =>
    r.taxClass === "standard"
      ? `${name.charAt(0).toUpperCase() + name.slice(1)}: ${percent(r.rateBp)}`
      : `${taxClassLabel(r.taxClass)}: ${percent(r.rateBp)}${r.source === "accountant" ? " (from your accountant)" : ""}${r.source === "standard_fallback" ? " (standard rate: no lower rate on file)" : ""}`,
  );
  return `${parts.join(". ")}.`;
}

/** The official guidance a question rests on, so the owner can read the rule itself. */
function Sources({ refs, label = "Official guidance" }: { refs: TaxReference[]; label?: string }) {
  if (refs.length === 0) return null;
  return (
    <div className="mt-4 border-t border-border pt-3 text-xs text-muted-foreground">
      <p className="font-medium">{label}</p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {refs.map((r) => (
          <li key={r.href}>
            {r.source}:{" "}
            <a
              href={r.href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-2 hover:no-underline"
            >
              {r.title}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AnswerBadge({ answer, number }: { answer: string; number: string | null }) {
  if (answer === "registered") return <Badge tone="success">{number ? `Yes, ${number}` : "Yes"}</Badge>;
  if (answer === "not_registered") return <Badge tone="neutral">No</Badge>;
  return <Badge tone="warning">Not answered</Badge>;
}

export default async function AdminTaxPage() {
  await requireAdmin("tax:write");
  const db = getDb();
  const sellsTo = [...new Set(MARKET_CODES.flatMap((c) => [...MARKETS[c].shipTo]))];
  const [ctx, saved, overrides, euSales, classRows, nexus] = await Promise.all([
    loadTaxContext(db),
    listTaxRegistrations(db),
    listRateOverrides(db),
    euCrossBorderSales(db),
    db.selectDistinct({ taxClass: products.taxClass }).from(products),
    sellsTo.includes("US") ? usNexusReport(db) : Promise.resolve([]),
  ]);
  const home = ctx.home;
  const homeName = countryName(home);
  const refs = taxReferences(home);
  const classes = classRows.map((r) => toTaxClass(r.taxClass) as TaxLineClass);
  const todos = taxTodos({ ctx, sellsTo, euSales, nexus, classes });
  const taxes = countryTaxes(ctx, sellsTo, { classes, euSales });
  const groups = groupCountries(taxes);
  const savedFor = (j: string) => saved.find((r) => r.jurisdiction === j) ?? null;
  const formAnswer = (j: string) => {
    const a = answerFor(ctx, j).answer;
    return a === "unknown" ? ("clear" as const) : a;
  };
  const otherEu = sellsTo.filter((c) => isEuCountry(c) && c !== home);
  const askOss = isEuCountry(home) && otherEu.length > 0;
  const askUk = home !== "GB" && sellsTo.includes("GB");
  const homeReg = ctx.registrations.find((r) => r.jurisdiction === home) ?? null;
  const ossReg = ctx.registrations.find((r) => r.jurisdiction === "EU") ?? null;
  const ukReg = ctx.registrations.find((r) => r.jurisdiction === "GB") ?? null;
  const progress = ossProgress(euSales);
  const rateCountries = sellsTo.filter(hasRates).sort((a, b) => countryName(a).localeCompare(countryName(b)));

  return (
    <Page
      title="Tax"
      subtitle="What the shop charges in each country, why, and what you need to do. You never type a tax rate: answer the questions and the shop works out the rest. Every change is recorded in the audit log."
    >
      <Section
        title="What you need to do"
        description={
          todos.length === 0
            ? undefined
            : "Most urgent first. Each one says why it matters and what happens if you leave it."
        }
      >
        {todos.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing right now. The shop tells you here when something about tax needs you.
          </p>
        ) : (
          <ul className="flex flex-col gap-4">
            {todos.map((t) => (
              <li key={t.key} className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={URGENCY[t.urgency].tone}>{URGENCY[t.urgency].label}</Badge>
                  <span className="text-sm font-medium">{t.title}</span>
                </div>
                <p className="max-w-prose text-sm text-muted-foreground">{t.body}</p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title={`Is the business registered for VAT in ${homeName}?`}
        description={`The business is based in ${homeName}, so this decides most things. You're registered if your tax office has given you a VAT number. A small business under its country's sales limit often isn't, and then it must not charge VAT at all. If you aren't sure, your accountant will know.`}
        action={<AnswerBadge {...answerFor(ctx, home)} />}
      >
        {homeReg && !savedFor(home) ? (
          <p className="mb-3 text-sm text-muted-foreground">
            The shop's settings file gives the VAT number {homeReg.number}, so the shop treats the business as
            registered. Save an answer here to change that.
          </p>
        ) : null}
        <RegistrationQuestion
          key={`${home}-${formAnswer(home)}`}
          jurisdiction={home}
          answer={formAnswer(home)}
          number={homeReg?.number ?? null}
          startsOn={homeReg?.startsOn ?? null}
          yes="Yes, it has a VAT number"
          no="No, it isn't registered for VAT"
          numberLabel="VAT number"
          numberHelp="As printed on letters from your tax office. It goes on your customers' receipts."
          saved={savedFor(home) !== null}
        />
        <Sources refs={refs.registering} />
      </Section>

      {askOss ? (
        <Section
          title="Have you joined the EU One Stop Shop?"
          description={`You sell to ${otherEu.length} other EU ${otherEu.length === 1 ? "country" : "countries"}. While those sales stay under ${euros(OSS_THRESHOLD_EUR_MINOR)} a year you charge ${homeName}'s VAT on them, just like a sale at home. Past that, the law asks for each customer's own country's VAT. The One Stop Shop is one sign-up with your own tax office that lets you pay all of it in a single return every three months. You can join before you reach the limit if you'd rather.`}
          action={<AnswerBadge {...answerFor(ctx, "EU")} />}
        >
          <div className="mb-4 flex flex-col gap-1.5">
            <Progress
              value={Math.min(100, Math.round(progress * 100))}
              aria-label="Share of the EU limit used"
            />
            <p className="text-sm text-muted-foreground">
              Sent to other EU countries so far this year: {euros(euSales.currentYearEurMinor)} of{" "}
              {euros(OSS_THRESHOLD_EUR_MINOR)}
              {euSales.previousYearEurMinor >= OSS_THRESHOLD_EUR_MINOR
                ? `. Last year was over the limit (${euros(euSales.previousYearEurMinor)}), so each customer's own country's VAT applies all this year.`
                : "."}
            </p>
          </div>
          <RegistrationQuestion
            key={`EU-${formAnswer("EU")}`}
            jurisdiction="EU"
            answer={formAnswer("EU")}
            number={ossReg?.number ?? null}
            startsOn={ossReg?.startsOn ?? null}
            yes="Yes, I've joined the One Stop Shop"
            no="No, not yet"
            numberLabel="Reference (optional)"
            numberHelp="The One Stop Shop uses your own VAT number, so you can leave this empty."
            numberOptional
            saved={savedFor("EU") !== null}
          />
          <Sources refs={refs.oneStopShop} />
        </Section>
      ) : null}

      {askUk ? (
        <Section
          title="Do you have a UK VAT number?"
          description="A business outside the UK that sends orders of £135 or less to UK customers must charge UK VAT at checkout and be registered with HMRC from its first sale. The shop keeps UK checkout closed until you answer yes. If you don't sell to the UK, answer no or leave this."
          action={<AnswerBadge {...answerFor(ctx, "GB")} />}
        >
          {ukReg && !savedFor("GB") ? (
            <p className="mb-3 text-sm text-muted-foreground">
              The server's settings (UK_VAT_REGISTERED and UK_VAT_NUMBER) say the business is registered. Save
              an answer here to change that.
            </p>
          ) : null}
          <RegistrationQuestion
            key={`GB-${formAnswer("GB")}`}
            jurisdiction="GB"
            answer={formAnswer("GB")}
            number={ukReg?.number ?? null}
            startsOn={ukReg?.startsOn ?? null}
            yes="Yes, I'm registered for UK VAT"
            no="No"
            numberLabel="UK VAT number"
            numberHelp="Starts with GB. It is printed on UK customers' receipts."
            saved={savedFor("GB") !== null}
          />
          <Sources refs={refs.uk} />
        </Section>
      ) : null}

      <Section
        title="What your customers are charged"
        description="Worked out from your answers above, for an order placed today. Prices in the shop already include VAT, so a different rate changes how much of the price is VAT, not what the customer pays."
        flush
      >
        <Table>
          <TableHeader className="bg-muted/60">
            <TableRow className="hover:bg-transparent">
              <TableHead className="px-4 text-xs text-muted-foreground">Delivered to</TableHead>
              <TableHead className="text-xs text-muted-foreground">Charged</TableHead>
              <TableHead className="px-4 text-xs text-muted-foreground">Why</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((g) => {
              const first = g[0];
              if (!first) return null;
              // Selling to the UK from outside it needs a UK registration: until the owner says yes, nothing
              // is sold there, so the row says that instead of a rate nobody is charged.
              const closed = first.country === "GB" && askUk && answerFor(ctx, "GB").answer !== "registered";
              // One Stop Shop: one row for every country, with each country's rates listed inside it.
              const each = !closed && g.length > 1 && first.position.scheme === "oss_destination";
              const others = closed || each ? [] : first.rates.filter((r) => r.taxClass !== "standard");
              const names = countryList(
                g.map((t) => t.country),
                3,
              );
              return (
                <TableRow key={g.map((t) => t.country).join("-")} className="align-top">
                  <TableCell className="px-4 font-medium whitespace-normal">
                    {names.charAt(0).toUpperCase() + names.slice(1)}
                  </TableCell>
                  <TableCell className="min-w-44 whitespace-normal">
                    <span className="block">
                      {closed
                        ? "Nothing yet: checkout is closed"
                        : each
                          ? "Each country's own VAT rate"
                          : headline(first)}
                    </span>
                    {each ? (
                      <details className="mt-1 text-xs text-muted-foreground">
                        <summary className="cursor-pointer">See the rate in each country</summary>
                        <ul className="mt-1.5 flex flex-col gap-1">
                          {[...g]
                            .sort((a, b) => countryName(a.country).localeCompare(countryName(b.country)))
                            .map((t) => (
                              <li key={t.country}>{rateLine(t)}</li>
                            ))}
                        </ul>
                      </details>
                    ) : null}
                    {others.map((r) => (
                      <span key={r.taxClass} className="block text-xs text-muted-foreground">
                        {taxClassLabel(r.taxClass)}: {percent(r.rateBp)}
                        {r.source === "accountant" ? " (from your accountant)" : ""}
                        {r.source === "standard_fallback" ? " (standard rate: no lower rate on file)" : ""}
                      </span>
                    ))}
                  </TableCell>
                  <TableCell className="px-4 whitespace-normal text-muted-foreground">
                    {closed
                      ? `The shop doesn't take orders for the United Kingdom until you answer yes to the UK question above. Once you do, it charges UK VAT at ${percent(rateFor("GB", "standard", { overrides: ctx.overrides, on: ctx.today }).rateBp)} on orders up to £135.`
                      : g.length > 1
                        ? explainScheme({
                            scheme: first.position.scheme,
                            home,
                            country: first.country,
                            destLabel: "these countries",
                          })
                        : first.why}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Section>

      <Section
        title="Rates from your accountant"
        description="The shop already knows each country's standard rate, and the lower rates it has on file. Add a rate here only if your accountant gives you a different one for a kind of goods in a country. It is used from the next order."
      >
        <div className="flex flex-col gap-6">
          {overrides.length > 0 ? (
            <ul className="flex flex-col gap-3">
              {overrides.map((o) => (
                <li key={`${o.country}-${o.taxClass}`} className="flex flex-wrap items-center gap-3 text-sm">
                  <span>
                    <span className="font-medium">
                      {taxClassLabel(o.taxClass)} in {countryName(o.country)}: {percent(o.rateBp)}
                    </span>
                    {o.note ? <span className="text-muted-foreground"> · {o.note}</span> : null}
                  </span>
                  <ActionForm
                    action={removeRateOverrideAction}
                    submit="Remove"
                    className="flex items-center gap-2"
                    confirm={`The shop will go back to its own rate for ${taxClassLabel(o.taxClass).toLowerCase()} in ${countryName(o.country)}.`}
                    danger
                  >
                    <input type="hidden" name="country" value={o.country} />
                    <input type="hidden" name="taxClass" value={o.taxClass} />
                  </ActionForm>
                </li>
              ))}
            </ul>
          ) : null}
          <ActionForm action={saveRateOverrideAction} submit="Add rate">
            <FieldGroup className="grid gap-3 sm:grid-cols-4">
              <Field>
                <FieldLabel htmlFor="rate-country">Country</FieldLabel>
                <OptionSelect
                  id="rate-country"
                  name="country"
                  defaultValue={rateCountries[0] ?? home}
                  options={rateCountries.map((c) => ({ value: c, label: countryName(c) }))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="rate-class">Kind of goods</FieldLabel>
                <OptionSelect
                  id="rate-class"
                  name="taxClass"
                  defaultValue="books"
                  options={TAX_CLASSES.filter((c) => c.key !== "zero").map((c) => ({
                    value: c.key,
                    label: c.label,
                  }))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="rate-rate">Rate (%)</FieldLabel>
                <Input
                  id="rate-rate"
                  name="rate"
                  required
                  inputMode="decimal"
                  placeholder="7"
                  maxLength={6}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="rate-note">Who told you (optional)</FieldLabel>
                <Input id="rate-note" name="note" maxLength={200} placeholder="Mary at Smith & Co" />
              </Field>
            </FieldGroup>
            <FieldDescription>
              {RATES_CONFIRMED_BY_ACCOUNTANT
                ? "The built-in rates have been checked for this shop."
                : "The built-in rates come with the shop and haven't been checked by your accountant yet. Ask them to look over the table above before you launch."}
            </FieldDescription>
          </ActionForm>
          <Sources refs={refs.rates} label="Where the built-in rates come from" />
        </div>
      </Section>
    </Page>
  );
}
