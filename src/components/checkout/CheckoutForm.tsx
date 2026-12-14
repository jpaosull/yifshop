"use client";
// One-page checkout: email, delivery address, delivery option, discount code, totals and Stripe's Payment
// Element (the only part that comes from Stripe; card data never touches our server). The element lists every
// way to pay the owner turned on in Stripe (cards, wallets, Klarna, iDEAL, ...; src/lib/payments/methods.ts).
//
// Flow on Pay: elements.submit() validates the card fields -> startPaymentAction prices the cart on the
// server and creates/updates the PaymentIntent -> stripe.confirmPayment with the returned client secret.
// The amount the browser shows is only a preview; the server's amount is what is charged.
//
// Offline payment (bank transfer or cheque, shop.config.ts) skips Stripe: placeOfflineOrderAction makes the
// order in Awaiting payment and returns the order page link, which says how to pay.
//
// Age-restricted items (alcohol, tobacco, nicotine; src/lib/restricted): the form adds the date of birth and
// declaration step, and never offers Stripe. The whole order is paid with the restricted-goods provider
// (startRestrictedPaymentAction returns its payment page), or offline, or not at all yet.
import type { Stripe, StripeElements } from "@stripe/stripe-js";
import { loadStripe } from "@stripe/stripe-js/pure";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  type PayState,
  placeOfflineOrderAction,
  previewQuoteAction,
  saveCheckoutDetailsAction,
  setDiscountCodeAction,
  startPaymentAction,
  startRestrictedPaymentAction,
} from "@/lib/checkout/actions";
import { checkField, type RuleField } from "@/lib/checkout/field-rules";
import { describeDiscount } from "@/lib/checkout/free-delivery";
import type { FulfilmentView } from "@/lib/checkout/fulfilment-options";
import type { ProductQuestions } from "@/lib/medicines/questions";
import { formatMoney, money } from "@/lib/money";
import { NEWSLETTER_CONSENT_TEXT } from "@/lib/newsletter/text";
import { elementsMethodOptions, returnPath } from "@/lib/payments/methods";
import { TurnstileWidget } from "@/lib/security/turnstile-widget";
import { cn } from "@/lib/utils";
import { AddressLookup, type FoundAddress } from "./AddressLookup";
import { DueDateFields } from "./DueDateFields";
import { GiftFields, type GiftOffer } from "./GiftFields";
import { HealthQuestions } from "./HealthQuestions";
import { RestrictedItemsStep } from "./RestrictedItemsStep";
import { Totals, type TotalsProps } from "./Totals";

export type CheckoutFormProps = {
  market: string;
  marketKey: string;
  currency: string;
  locale: string;
  /** Delivery countries offered: [code, name]. A single entry is shown as fixed text. */
  countries: [string, string][];
  shippingOptions: { method: string; amountMinor: number; minDays: number | null; maxDays: number | null }[];
  initial: {
    email: string;
    name: string;
    line1: string;
    line2: string;
    city: string;
    region: string;
    postalCode: string;
    country: string;
    phone: string;
    shippingMethod: string;
    discountCode: string;
  };
  /** Why the code saved on the cart no longer works, if it doesn't. */
  initialDiscountError?: string | null;
  initialTotals: Omit<TotalsProps, "currency" | "locale">;
  publishableKey: string | null;
  /**
   * The cart starts a subscription: the Payment Element offers only methods Stripe can charge again for
   * renewals (src/lib/payments/methods.ts), matching the intent's setup_future_usage.
   */
  subscription?: boolean;
  /** What offline payment is called ("Bank transfer"), or null when the shop doesn't offer it. */
  offlineLabel: string | null;
  /** Minutes after payment in which the customer can fix details or cancel. 0: no such window. */
  holdMinutes: number;
  turnstileSiteKey: string | null;
  /** Day first or month first, for the date of birth. */
  dateOrder?: "dmy" | "mdy";
  /** Something in the cart has a minimum age: the date of birth and declaration step is shown. */
  ageCheck?: { minimumAge: number } | null;
  /** Medicines in the cart with health questions (src/lib/medicines): asked in the same step. */
  healthQuestions?: ProductQuestions[] | null;
  /**
   * Something in the cart is alcohol, tobacco or nicotine: card payment through Stripe is never offered.
   * `provider`: the restricted-goods provider takes the payment. Null when nothing restricted is in the cart.
   */
  restrictedPayment?: { provider: boolean } | null;
  /**
   * Delivery dates and click and collect (src/lib/checkout/fulfilment-options.ts): the delivery dates, and
   * the collection points that can take this cart with their own dates. Absent: delivery only, no dates.
   */
  fulfilment?: FulfilmentView | null;
  /** Gift options (src/lib/gifts): offered for this cart in this market, with gift wrap's price. Null: not. */
  gift?: GiftOffer | null;
  /** Address lookup is on (src/lib/address-lookup): "Find your address" above the address fields. */
  addressLookup?: boolean;
};

/** Storefront controls are taller and larger than the shadcn default. */
const controlClass = "h-12 bg-background px-3 text-lg md:text-lg";

/** A theme colour for Stripe's appearance API, which needs a concrete colour, not var(). */
function themeColor(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** Fields the browser checks as they are left; the server's zod schema stays the authority. */
const RULE_FIELDS: readonly RuleField[] = [
  "email",
  "phone",
  "name",
  "line1",
  "line2",
  "city",
  "region",
  "postalCode",
  "country",
];
/** The address fields: not asked when the order is collected. */
const ADDRESS_FIELDS: readonly RuleField[] = ["line1", "line2", "city", "region", "postalCode", "country"];
/** Fields kept on the cart while typing (the discount code is saved by Apply and Remove). */
const SAVED_FIELDS = [...RULE_FIELDS, "shippingMethod"] as const;
const isRuleField = (n: string): n is RuleField => (RULE_FIELDS as readonly string[]).includes(n);

/** Where each server error key lives in the form, for the summary links. */
const SUMMARY_LABELS: Record<string, string> = {
  email: "Email",
  phone: "Phone",
  name: "Full name",
  line1: "Address",
  line2: "Address line 2",
  city: "Town or city",
  region: "State or region",
  postalCode: "Postcode",
  country: "Country",
  shippingMethod: "Delivery",
  collectionPoint: "Collection point",
  dueDate: "Day",
  giftMessage: "Gift message",
  giftWrap: "Gift wrap",
  discountCode: "Discount code",
  birthDate: "Date of birth",
  ageDeclaration: "Age",
};

export function CheckoutForm(props: CheckoutFormProps) {
  const id = useId();
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const stripeRef = useRef<Stripe | null>(null);
  const elementsRef = useRef<StripeElements | null>(null);
  const [totals, setTotals] = useState(props.initialTotals);
  const [message, setMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[] | undefined>>({});
  const [discountNote, setDiscountNote] = useState<string | null>(props.initialDiscountError ?? null);
  const [discountOk, setDiscountOk] = useState<string | null>(null);
  // What the customer is typing in the box, and the code that is actually applied (priced and submitted).
  const [discountEntry, setDiscountEntry] = useState(props.initial.discountCode);
  const [appliedCode, setAppliedCode] = useState(props.initialTotals.discountCode ?? "");
  const appliedRef = useRef(appliedCode);
  appliedRef.current = appliedCode;
  const initialAmountRef = useRef(props.initialTotals.totalMinor);
  const [discountBusy, setDiscountBusy] = useState<"apply" | "remove" | null>(null);
  const [summaryFocus, setSummaryFocus] = useState(0);
  const summaryRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [turnstileKey, setTurnstileKey] = useState(0);
  const [repricing, startTransition] = useTransition();
  const onToken = useCallback(() => {}, []);
  const isUS = props.marketKey === "US";
  const restricted = props.restrictedPayment ?? null;
  const subscription = props.subscription ?? false;
  // Stripe never takes restricted items: the card form isn't even loaded for them.
  const cardOffered = Boolean(props.publishableKey) && !restricted;
  const restrictedOffered = Boolean(restricted?.provider);
  const offlineOffered = props.offlineLabel !== null;
  const [method, setMethod] = useState<"card" | "offline" | "restricted">(
    restrictedOffered ? "restricted" : cardOffered ? "card" : "offline",
  );
  // The chosen delivery option. Read from here, not the form, because the radio's hidden input only catches
  // up on the next render, after the handler that re-prices has already run.
  const [shipping, setShipping] = useState(
    props.initial.shippingMethod || props.shippingOptions[0]?.method || "",
  );
  const shippingRef = useRef(shipping);
  shippingRef.current = shipping;
  // Delivery or click and collect, and which point. Refs for the same reason as the delivery option.
  const points = props.fulfilment?.points ?? [];
  const [how, setHow] = useState<"delivery" | "collection">("delivery");
  const [pointId, setPointId] = useState(points[0]?.id ?? "");
  // Gift wrap ticked: priced by the server like everything else.
  const giftWrapRef = useRef(false);
  const collectRef = useRef("");
  collectRef.current = how === "collection" ? pointId : "";
  const collecting = how === "collection";
  const point = collecting ? (points.find((p) => p.id === pointId) ?? null) : null;
  const due = point ? point.due : (props.fulfilment?.delivery ?? null);

  // Stripe.js is fetched only here, on the checkout page, when this component mounts.
  useEffect(() => {
    if (!props.publishableKey || restricted || !mountRef.current) return;
    setReady(false);
    let cancelled = false;
    let unmount: (() => void) | null = null;
    loadStripe(props.publishableKey).then((stripe) => {
      if (!stripe || cancelled || !mountRef.current) return;
      stripeRef.current = stripe;
      const elements = stripe.elements({
        mode: "payment",
        amount: initialAmountRef.current,
        currency: props.currency.toLowerCase(),
        // The methods shop.paymentMethods allows (cards and wallets, or everything turned on in Stripe).
        ...elementsMethodOptions(subscription),
        appearance: {
          theme: "stripe",
          variables: {
            colorPrimary: themeColor("--primary", "#16181d"),
            colorText: themeColor("--foreground", "#16181d"),
            colorBackground: themeColor("--background", "#ffffff"),
            colorDanger: themeColor("--destructive", "#991b1b"),
            borderRadius: "10px",
          },
        },
      });
      elementsRef.current = elements;
      const pe = elements.create("payment", { layout: "tabs" });
      pe.on("ready", () => setReady(true));
      pe.mount(mountRef.current);
      unmount = () => pe.destroy();
    });
    return () => {
      cancelled = true;
      unmount?.();
    };
  }, [props.publishableKey, props.currency, restricted, subscription]);

  /** Re-price on the server after a delivery, country or code change. */
  const refreshTotals = useCallback(
    (
      override: {
        discountCode?: string;
        keepMessage?: boolean;
        keepNote?: boolean;
        shippingMethod?: string;
        collectionPoint?: string;
        giftWrap?: boolean;
      } = {},
    ) => {
      const f = formRef.current;
      if (!f) return;
      const fd = new FormData(f);
      startTransition(async () => {
        const r = await previewQuoteAction({
          market: props.market,
          shippingMethod: override.shippingMethod ?? shippingRef.current,
          discountCode: override.discountCode ?? appliedRef.current,
          region: String(fd.get("region") ?? ""),
          country: String(fd.get("country") ?? ""),
          collectionPoint: override.collectionPoint ?? collectRef.current,
          giftWrap: override.giftWrap ?? giftWrapRef.current,
        });
        if (!r.ok) {
          setMessage(r.message);
          return;
        }
        if (!override.keepMessage) setMessage(null);
        if (!override.keepNote) setDiscountNote(r.discountMessage);
        const q = r.quote;
        const fmtNow = (minor: number) => formatMoney(money(minor, props.currency), props.locale);
        setDiscountOk(
          q.discount
            ? `Code ${q.discount.code} applied${(() => {
                const what = describeDiscount(
                  { discountMinor: q.discountMinor, freeShipping: q.discount.freeShipping },
                  fmtNow,
                );
                return what ? `. ${what}` : "";
              })()}`
            : null,
        );
        setTotals({
          subtotalMinor: q.subtotalMinor,
          saleSavingsMinor: q.saleSavingsMinor,
          discountMinor: q.discountMinor,
          discountCode: q.discount?.code ?? null,
          shippingMinor: q.shipping?.amountMinor ?? null,
          giftWrapMinor: q.giftWrap?.amountMinor ?? null,
          giftWrap: q.giftWrap !== null,
          taxMinor: q.taxMinor,
          taxInclusive: q.taxInclusive,
          totalMinor: q.totalMinor,
          taxEstimate: q.destinationCountry === "EU",
          sellerVatNumber: props.initialTotals.sellerVatNumber,
        });
        await elementsRef.current?.update({ amount: q.totalMinor });
      });
    },
    [props.market, props.currency, props.locale, props.initialTotals.sellerVatNumber],
  );

  /** Apply or remove the code: it is saved on the cart (so the cart page agrees), then the totals refresh. */
  function changeDiscount(kind: "apply" | "remove") {
    if (discountBusy) return;
    const code = kind === "remove" ? "" : discountEntry.trim();
    if (kind === "apply" && !code) {
      setDiscountOk(null);
      setDiscountNote("Enter a code");
      return;
    }
    setDiscountBusy(kind);
    setDiscountNote(null);
    setDiscountOk(null);
    startTransition(async () => {
      try {
        const r = await setDiscountCodeAction({ market: props.market, code });
        if (!r.ok) {
          // The cart keeps the code that was already applied; price with that one, so the total on screen
          // is what Pay charges. The rejected entry stays in the box with the reason.
          refreshTotals({ discountCode: appliedRef.current, keepNote: true });
          setDiscountNote(r.message);
          return;
        }
        const next = r.code ?? "";
        setAppliedCode(next);
        appliedRef.current = next;
        setDiscountEntry(next);
        refreshTotals({ discountCode: next });
      } finally {
        setDiscountBusy(null);
      }
    });
  }

  /** Keep what is typed on the cart: soon after typing stops, at once when a field is left. */
  const scheduleSave = useCallback(
    (now = false, shippingMethod?: string) => {
      if (busyRef.current) return;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      const run = () => {
        const f = formRef.current;
        if (!f || busyRef.current) return;
        const fd = new FormData(f);
        const body: { market: string } & Record<string, string> = { market: props.market };
        // Collecting: the address isn't on the form, so only the contact details are kept.
        const collectingNow = collectRef.current !== "";
        for (const k of SAVED_FIELDS) {
          if (collectingNow && (k === "shippingMethod" || (ADDRESS_FIELDS as readonly string[]).includes(k)))
            continue;
          body[k] = String(fd.get(k) ?? "");
        }
        if (!collectingNow) body.shippingMethod = shippingMethod ?? shippingRef.current;
        saveCheckoutDetailsAction(body).catch(() => {});
      };
      if (now) run();
      else saveTimer.current = setTimeout(run, 800);
    },
    [props.market],
  );
  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );

  /** The country picked on the form, for the address search. */
  const currentCountry = useCallback(
    () => String(new FormData(formRef.current ?? undefined).get("country") ?? ""),
    [],
  );

  /** Put a looked-up address into the fields (they stay editable), then check, re-price and save. */
  function fillAddress(a: FoundAddress) {
    const f = formRef.current;
    if (!f) return;
    for (const name of ["line1", "line2", "city", "region", "postalCode", "country"] as const) {
      const el = f.elements.namedItem(name);
      if (el instanceof HTMLSelectElement) {
        if ([...el.options].some((o) => o.value === a[name])) el.value = a[name];
      } else if (el instanceof HTMLInputElement && el.type !== "hidden") {
        el.value = a[name];
      }
      checkOne(name, String(new FormData(f).get(name) ?? ""));
    }
    // The region and country can change tax and delivery.
    refreshTotals();
    scheduleSave(true);
  }

  /** Check one field as it is left (or while fixing it). */
  function checkOne(name: string, value: string) {
    if (!isRuleField(name)) return;
    const problem = checkField(props.marketKey, name, value);
    setFieldErrors((prev) =>
      prev[name]?.[0] === problem ? prev : { ...prev, [name]: problem ? [problem] : undefined },
    );
  }

  /** Errors for every field, in form order; used before Pay so the customer isn't sent to the server first. */
  function checkAll(form: HTMLFormElement): Record<string, string[] | undefined> {
    const fd = new FormData(form);
    const found: Record<string, string[] | undefined> = {};
    for (const name of RULE_FIELDS) {
      if (collectRef.current && ADDRESS_FIELDS.includes(name)) continue;
      const problem = checkField(props.marketKey, name, String(fd.get(name) ?? ""));
      if (problem) found[name] = [problem];
    }
    return found;
  }

  function showErrors(errors: Record<string, string[] | undefined>) {
    setFieldErrors(errors);
    setSummaryFocus((n) => n + 1);
  }

  // After a failed submit, move focus to the error summary so it is read out and the links are reachable.
  useEffect(() => {
    if (summaryFocus > 0) summaryRef.current?.focus();
  }, [summaryFocus]);

  async function payOffline(form: HTMLFormElement) {
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    setFieldErrors({});
    try {
      const r = await placeOfflineOrderAction(new FormData(form));
      if (!r.ok) {
        setMessage(r.message);
        if (r.fieldErrors && Object.keys(r.fieldErrors).length > 0) showErrors(r.fieldErrors);
        return;
      }
      router.push(r.url);
    } finally {
      busyRef.current = false;
      setBusy(false);
      setTurnstileKey((k) => k + 1);
    }
  }

  async function payRestricted(form: HTMLFormElement) {
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    setFieldErrors({});
    let leaving = false;
    try {
      const r = await startRestrictedPaymentAction(new FormData(form));
      if (!r.ok) {
        setMessage(r.message);
        if (r.fieldErrors && Object.keys(r.fieldErrors).length > 0) showErrors(r.fieldErrors);
        return;
      }
      // The provider's own payment page; it sends the customer back to the confirmation page.
      leaving = true;
      window.location.assign(r.url);
    } finally {
      if (!leaving) {
        busyRef.current = false;
        setBusy(false);
        setTurnstileKey((k) => k + 1);
      }
    }
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Enter pressed twice, or Pay clicked while a payment is already going: only one goes through.
    if (busyRef.current) return;
    const form = e.currentTarget;
    const problems = checkAll(form);
    if (Object.keys(problems).length > 0) {
      setMessage(null);
      showErrors(problems);
      return;
    }
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (method === "offline") {
      await payOffline(form);
      return;
    }
    if (method === "restricted") {
      await payRestricted(form);
      return;
    }
    const stripe = stripeRef.current;
    const elements = elementsRef.current;
    if (!stripe || !elements) {
      setMessage("The card form hasn't loaded yet. Please wait a moment");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    setFieldErrors({});
    try {
      const submitted = await elements.submit();
      if (submitted.error) {
        setMessage(submitted.error.message ?? "Check your card details");
        return;
      }
      const fd = new FormData(form);
      const r: PayState = await startPaymentAction(fd);
      if (!r.ok) {
        setMessage(r.message);
        if (r.fieldErrors && Object.keys(r.fieldErrors).length > 0) showErrors(r.fieldErrors);
        return;
      }
      if (r.amountMinor !== totals.totalMinor) {
        // The server's price differs from what the customer saw: show it and let them check it, never
        // charge an amount they haven't seen.
        setTotals((t) => ({ ...t, totalMinor: r.amountMinor }));
        await elements.update({ amount: r.amountMinor });
        refreshTotals({ keepMessage: true });
        setMessage(
          `Your total changed to ${formatMoney(money(r.amountMinor, props.currency), props.locale)}. Check it and press Pay again.`,
        );
        return;
      }
      // Redirect methods (iDEAL, Klarna, ...) leave for the bank or provider and come back here; cards and
      // wallets usually finish in the page and are sent on below.
      const returnUrl = `${window.location.origin}${returnPath(props.market)}`;
      const { error, paymentIntent } = await stripe.confirmPayment({
        elements,
        clientSecret: r.clientSecret,
        confirmParams: {
          return_url: returnUrl,
          payment_method_data: {
            billing_details: { name: String(fd.get("name") ?? ""), email: String(fd.get("email") ?? "") },
          },
        },
        redirect: "if_required",
      });
      if (error) {
        setMessage(error.message ?? "Your payment didn't go through. Please try again");
        return;
      }
      const params = new URLSearchParams({
        payment_intent: paymentIntent?.id ?? r.paymentIntentId,
        payment_intent_client_secret: r.clientSecret,
      });
      router.push(`/${props.market}/order/confirmed?${params.toString()}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
      // Turnstile tokens work once: get a fresh one for the next attempt.
      setTurnstileKey((k) => k + 1);
    }
  }

  const err = (k: string) => fieldErrors[k]?.[0];
  /** One wiring for every control: invalid state and the id of the message that describes it. */
  const aria = (k: string) => ({
    "aria-invalid": err(k) ? (true as const) : undefined,
    "aria-describedby": err(k) ? `${id}-${k}-err` : undefined,
  });
  // Not role="alert": the summary above is the live region; this text is only tied to its control.
  const errorText = (k: string) =>
    err(k) ? (
      <FieldDescription id={`${id}-${k}-err`} className="font-bold text-destructive">
        {err(k)}
      </FieldDescription>
    ) : null;
  const field = (
    name: keyof CheckoutFormProps["initial"],
    label: string,
    opts: { optional?: boolean; autoComplete?: string; type?: string } = {},
  ) => (
    <Field data-invalid={err(name) ? true : undefined}>
      <FieldLabel htmlFor={`${id}-${name}`} className="text-base font-bold">
        {label}
        {opts.optional ? <span className="font-normal text-muted-foreground"> (optional)</span> : null}
      </FieldLabel>
      <Input
        id={`${id}-${name}`}
        name={name}
        type={opts.type ?? "text"}
        defaultValue={props.initial[name]}
        autoComplete={opts.autoComplete}
        required={!opts.optional}
        {...aria(name)}
        onBlur={(e) => {
          checkOne(name, e.currentTarget.value);
          scheduleSave(true);
        }}
        onInput={(e) => {
          // Once a field has been flagged, clear the flag as soon as the value is fixed.
          if (err(name)) checkOne(name, e.currentTarget.value);
          scheduleSave();
        }}
        className={controlClass}
      />
      {errorText(name)}
    </Field>
  );

  /** Summary entries in form order, each pointing at the control it is about. */
  const summaryItems = Object.entries(fieldErrors)
    .filter(([, v]) => v?.[0])
    .map(([key, v]) => ({
      key,
      message: v?.[0] ?? "",
      target:
        key === "shippingMethod"
          ? `${id}-ship`
          : key === "collectionPoint"
            ? `${id}-how`
            : key === "discountCode"
              ? `${id}-discount`
              : key === "birthDate"
                ? `${id}-${props.dateOrder === "mdy" ? "birthMonth" : "birthDay"}`
                : `${id}-${key}`,
    }));
  const rank = (key: string) => {
    // Health questions sit after the age step and before delivery.
    if (key.startsWith("hq__") || key.startsWith("hqack__"))
      return Object.keys(SUMMARY_LABELS).indexOf("ageDeclaration") + 0.5;
    const i = Object.keys(SUMMARY_LABELS).indexOf(key);
    return i < 0 ? 99 : i;
  };
  summaryItems.sort((a, b) => rank(a.key) - rank(b.key));

  const fmt = (minor: number) => formatMoney(money(minor, props.currency), props.locale);
  const discountIsError = Boolean(err("discountCode") || discountNote);
  const paymentChoices: { value: "card" | "offline" | "restricted"; label: string; note: string }[] = [
    ...(cardOffered
      ? [{ value: "card" as const, label: "Card", note: "Pay now by debit or credit card" }]
      : []),
    ...(restrictedOffered
      ? [
          {
            value: "restricted" as const,
            label: "Card",
            note: "Pay now by debit or credit card on our payment partner's secure page",
          },
        ]
      : []),
    ...(offlineOffered
      ? [
          {
            value: "offline" as const,
            label: props.offlineLabel ?? "",
            note: "Place the order now and pay afterwards. We send it when your payment arrives",
          },
        ]
      : []),
  ];

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-8">
      <input type="hidden" name="market" value={props.market} />

      {summaryItems.length > 0 ? (
        <Alert
          ref={summaryRef}
          tabIndex={-1}
          variant="destructive"
          aria-labelledby={`${id}-summary-title`}
          className="border-destructive/40 bg-destructive/5 p-4 text-base"
        >
          <AlertTitle id={`${id}-summary-title`} className="font-bold">
            Please fix {summaryItems.length === 1 ? "this" : "these"} before you pay
          </AlertTitle>
          <AlertDescription>
            <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
              {summaryItems.map((it) => (
                <li key={it.key}>
                  <a
                    href={`#${it.target}`}
                    onClick={(e) => {
                      e.preventDefault();
                      const el = document.getElementById(it.target);
                      // A radio group: focus the option that takes keyboard focus (the hidden input can't).
                      (el?.matches('[role="radiogroup"]')
                        ? (el.querySelector<HTMLElement>('[role="radio"][tabindex="0"]') ??
                          el.querySelector<HTMLElement>('[role="radio"]'))
                        : el
                      )?.focus();
                    }}
                    className="font-semibold underline underline-offset-2"
                  >
                    {SUMMARY_LABELS[it.key]
                      ? `${SUMMARY_LABELS[it.key]}: `
                      : it.key.startsWith("hq")
                        ? "Health question: "
                        : ""}
                    {it.message}
                  </a>
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <FieldSet>
        <FieldLegend className="mb-2 font-display font-normal data-[variant=legend]:text-2xl">
          Your details
        </FieldLegend>
        <FieldGroup className="gap-4">
          {field("email", "Email", { autoComplete: "email", type: "email" })}
          {field("phone", collecting ? "Phone" : "Phone, for the courier", {
            optional: true,
            autoComplete: "tel",
            type: "tel",
          })}
          {/* Never pre-ticked, never required: consent must be a free, separate choice. */}
          <Field orientation="horizontal" className="items-start">
            <Checkbox id={`${id}-newsletter`} name="newsletter" value="on" className="mt-1 size-5" />
            <FieldLabel htmlFor={`${id}-newsletter`} className="text-base font-normal">
              <span>
                {NEWSLETTER_CONSENT_TEXT} <span className="text-muted-foreground">(optional)</span>
              </span>
            </FieldLabel>
          </Field>
        </FieldGroup>
      </FieldSet>

      {points.length > 0 ? (
        <FieldSet>
          <FieldLegend
            id={`${id}-how-legend`}
            className="mb-2 font-display font-normal data-[variant=legend]:text-2xl"
          >
            Delivery or collection
          </FieldLegend>
          {errorText("collectionPoint")}
          {/* The groups have no name: the hidden inputs carry the values in a native form post. */}
          <input type="hidden" name="fulfilment" value={how} />
          {collecting ? <input type="hidden" name="collectionPoint" value={pointId} /> : null}
          <RadioGroup
            id={`${id}-how`}
            aria-labelledby={`${id}-how-legend`}
            value={how}
            onValueChange={(v) => {
              const next = v === "collection" ? "collection" : "delivery";
              setHow(next);
              collectRef.current = next === "collection" ? pointId : "";
              setFieldErrors((prev) => ({ ...prev, dueDate: undefined, collectionPoint: undefined }));
              refreshTotals({ collectionPoint: collectRef.current });
              if (next === "delivery") scheduleSave(true);
            }}
          >
            {(
              [
                ["delivery", "Delivery", "We send it to your address"],
                [
                  "collection",
                  "Collect",
                  points.length === 1 && points[0]
                    ? `Collect it from ${points[0].name}`
                    : "Collect it from one of our locations",
                ],
              ] as const
            ).map(([value, title, note]) => (
              <FieldLabel key={value} htmlFor={`${id}-how-${value}`} className="bg-background text-base">
                <Field orientation="horizontal" className="items-center px-4! py-3.5!">
                  <RadioGroupItem value={value} id={`${id}-how-${value}`} className="size-5" />
                  <FieldContent>
                    <FieldTitle className="text-base font-normal">{title}</FieldTitle>
                    <FieldDescription>{note}</FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            ))}
          </RadioGroup>
          {collecting && points.length > 1 ? (
            <RadioGroup
              aria-label="Where to collect"
              value={pointId}
              onValueChange={(v) => {
                const next = String(v);
                setPointId(next);
                collectRef.current = next;
                setFieldErrors((prev) => ({ ...prev, dueDate: undefined }));
                refreshTotals({ collectionPoint: next });
              }}
              className="mt-2"
            >
              {points.map((p) => (
                <FieldLabel key={p.id} htmlFor={`${id}-point-${p.id}`} className="bg-background text-base">
                  <Field orientation="horizontal" className="items-center px-4! py-3.5!">
                    <RadioGroupItem value={p.id} id={`${id}-point-${p.id}`} className="size-5" />
                    <FieldContent>
                      <FieldTitle className="text-base font-normal">{p.name}</FieldTitle>
                      <FieldDescription>{p.addressLines.join(", ")}</FieldDescription>
                    </FieldContent>
                    <span className="font-bold">{p.feeMinor === 0 ? "Free" : fmt(p.feeMinor)}</span>
                  </Field>
                </FieldLabel>
              ))}
            </RadioGroup>
          ) : null}
          {point ? (
            <Card className="mt-2 rounded-xl bg-muted shadow-none ring-0">
              <CardContent className="flex flex-col gap-2 text-base">
                <address className="not-italic">
                  <strong>{point.name}</strong>
                  {point.addressLines.map((l) => (
                    <span key={l} className="block">
                      {l}
                    </span>
                  ))}
                </address>
                {point.hours ? (
                  <p className="whitespace-pre-line text-muted-foreground">{point.hours}</p>
                ) : null}
                {point.instructions ? <p className="whitespace-pre-line">{point.instructions}</p> : null}
                <p className="text-muted-foreground">
                  {point.readyHours > 0
                    ? `Usually ready within ${point.readyHours} ${point.readyHours === 1 ? "hour" : "hours"}. `
                    : ""}
                  We email you when it&apos;s ready to collect.{" "}
                  {points.length === 1 ? (point.feeMinor === 0 ? "Free." : `${fmt(point.feeMinor)}.`) : null}
                </p>
              </CardContent>
            </Card>
          ) : null}
        </FieldSet>
      ) : null}

      <FieldSet>
        <FieldLegend
          id={`${id}-ship-legend`}
          className="mb-2 font-display font-normal data-[variant=legend]:text-2xl"
        >
          {collecting ? "Who is collecting" : "Delivery address"}
        </FieldLegend>
        <FieldGroup className="gap-4">
          {field("name", "Full name", { autoComplete: "name" })}
          {collecting ? null : (
            <>
              {props.addressLookup ? (
                <AddressLookup
                  market={props.market}
                  currentCountry={currentCountry}
                  onFound={fillAddress}
                  onManual={() => document.getElementById(`${id}-line1`)?.focus()}
                  controlClass={controlClass}
                />
              ) : null}
              {field("line1", "Address", { autoComplete: "address-line1" })}
              {field("line2", "Address line 2", { optional: true, autoComplete: "address-line2" })}
              {field("city", "Town or city", { autoComplete: "address-level2" })}
              {field("region", isUS ? "State (two letters)" : "County or region", {
                optional: !isUS,
                autoComplete: "address-level1",
              })}
              {field("postalCode", isUS ? "ZIP code" : props.marketKey === "IE" ? "Eircode" : "Postcode", {
                optional: props.marketKey === "IE",
                autoComplete: "postal-code",
              })}
              {props.countries.length === 1 && props.countries[0] ? (
                <p className="text-base">
                  <input type="hidden" name="country" value={props.countries[0][0]} />
                  Country: <strong>{props.countries[0][1]}</strong>
                </p>
              ) : (
                <Field data-invalid={err("country") ? true : undefined}>
                  <FieldLabel htmlFor={`${id}-country`} className="text-base font-bold">
                    Country
                  </FieldLabel>
                  {/* A native select: Base UI's Select injects inline styles the strict CSP refuses. */}
                  <select
                    id={`${id}-country`}
                    name="country"
                    defaultValue={props.initial.country}
                    onChange={(e) => {
                      checkOne("country", e.currentTarget.value);
                      refreshTotals();
                      scheduleSave(true);
                    }}
                    onBlur={(e) => checkOne("country", e.currentTarget.value)}
                    autoComplete="country"
                    required
                    className={cn(
                      controlClass,
                      "w-full rounded-lg border border-input outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20",
                    )}
                    {...aria("country")}
                  >
                    <option value="">Choose a country</option>
                    {props.countries.map(([code, name]) => (
                      <option key={code} value={code}>
                        {name}
                      </option>
                    ))}
                  </select>
                  {errorText("country")}
                </Field>
              )}
            </>
          )}
        </FieldGroup>
      </FieldSet>

      {props.ageCheck || props.healthQuestions?.length ? (
        <RestrictedItemsStep
          idPrefix={id}
          minimumAge={props.ageCheck?.minimumAge ?? null}
          dateOrder={props.dateOrder ?? "dmy"}
          errors={{ birthDate: err("birthDate"), ageDeclaration: err("ageDeclaration") }}
          controlClass={controlClass}
        >
          {props.healthQuestions?.length ? (
            <HealthQuestions
              idPrefix={id}
              products={props.healthQuestions}
              errors={Object.fromEntries(Object.entries(fieldErrors).map(([k, v]) => [k, v?.[0]]))}
              controlClass={controlClass}
            />
          ) : null}
        </RestrictedItemsStep>
      ) : null}

      {collecting ? null : (
        <FieldSet>
          <FieldLegend className="mb-2 font-display font-normal data-[variant=legend]:text-2xl">
            Delivery
          </FieldLegend>
          {errorText("shippingMethod")}
          {/* The group has no name: the hidden input below carries the value in a native form post. */}
          <input type="hidden" name="shippingMethod" value={shipping} />
          <RadioGroup
            id={`${id}-ship`}
            aria-labelledby={`${id}-ship-legend`}
            aria-invalid={err("shippingMethod") ? true : undefined}
            aria-describedby={err("shippingMethod") ? `${id}-shippingMethod-err` : undefined}
            value={shipping}
            onValueChange={(v) => {
              const next = String(v);
              setShipping(next);
              shippingRef.current = next;
              refreshTotals({ shippingMethod: next });
              scheduleSave(true, next);
            }}
          >
            {props.shippingOptions.map((s, i) => (
              <FieldLabel key={s.method} htmlFor={`${id}-ship-${i}`} className="bg-background text-base">
                <Field orientation="horizontal" className="items-center px-4! py-3.5!">
                  <RadioGroupItem value={s.method} id={`${id}-ship-${i}`} className="size-5" />
                  <FieldContent>
                    <FieldTitle className="text-base font-normal capitalize">{s.method}</FieldTitle>
                    {s.minDays && s.maxDays ? (
                      <FieldDescription>
                        {s.minDays} to {s.maxDays} working days
                      </FieldDescription>
                    ) : null}
                  </FieldContent>
                  <span className="font-bold">{fmt(s.amountMinor)}</span>
                </Field>
              </FieldLabel>
            ))}
          </RadioGroup>
        </FieldSet>
      )}

      {due && (due.choice !== "off" || due.reason) ? (
        <FieldSet>
          <FieldLegend className="mb-2 font-display font-normal data-[variant=legend]:text-2xl">
            {collecting ? "When to collect" : "When to deliver"}
          </FieldLegend>
          <DueDateFields
            key={`${how}-${point?.id ?? ""}`}
            idPrefix={id}
            due={due}
            collecting={collecting}
            error={err("dueDate")}
            controlClass={controlClass}
          />
        </FieldSet>
      ) : null}

      {props.gift ? (
        <FieldSet>
          <FieldLegend className="mb-2 font-display font-normal data-[variant=legend]:text-2xl">
            Gift
          </FieldLegend>
          <GiftFields
            idPrefix={id}
            offer={props.gift}
            errors={{ giftMessage: err("giftMessage"), giftWrap: err("giftWrap") }}
            onWrapChange={(wrap) => {
              giftWrapRef.current = wrap;
              setFieldErrors((prev) => ({ ...prev, giftWrap: undefined }));
              refreshTotals({ giftWrap: wrap });
            }}
          />
        </FieldSet>
      ) : null}

      <Field data-invalid={discountIsError ? true : undefined}>
        <FieldLabel htmlFor={`${id}-discount`} className="text-base font-bold">
          Discount code <span className="font-normal text-muted-foreground">(optional)</span>
        </FieldLabel>
        <div className="flex gap-2">
          {/* Only the applied code is submitted; the visible box is just where a new code is typed. */}
          <input type="hidden" name="discountCode" value={appliedCode} />
          <Input
            id={`${id}-discount`}
            name="discountEntry"
            value={discountEntry}
            onChange={(e) => {
              setDiscountEntry(e.target.value);
              setDiscountOk(null);
            }}
            onKeyDown={(e) => {
              // Enter here applies the code; it must not submit the form and start a payment.
              if (e.key === "Enter") {
                e.preventDefault();
                changeDiscount("apply");
              }
            }}
            autoComplete="off"
            maxLength={64}
            className={cn(controlClass, "min-w-0 flex-1 uppercase")}
            aria-invalid={discountIsError ? true : undefined}
            aria-describedby={`${id}-discount-status`}
          />
          <Button
            type="button"
            variant="outline"
            size="xl"
            shape="pill"
            onClick={() => changeDiscount("apply")}
            disabled={discountBusy !== null}
          >
            {discountBusy === "apply" ? "Applying…" : "Apply"}
          </Button>
          {totals.discountCode ? (
            <Button
              type="button"
              variant="ghost"
              size="xl"
              shape="pill"
              className="px-3 underline underline-offset-4"
              onClick={() => changeDiscount("remove")}
              disabled={discountBusy !== null}
              aria-label={`Remove code ${totals.discountCode}`}
            >
              {discountBusy === "remove" ? "Removing…" : "Remove"}
            </Button>
          ) : null}
        </div>
        <p
          id={`${id}-discount-status`}
          role="status"
          aria-live="polite"
          className={cn("text-sm", discountIsError ? "font-bold text-destructive" : "text-muted-foreground")}
        >
          {err("discountCode") ?? discountNote ?? discountOk ?? ""}
        </p>
      </Field>

      <Card
        role="region"
        aria-label="Order total"
        aria-live="polite"
        aria-busy={repricing}
        className={cn(
          "rounded-2xl bg-muted shadow-none ring-0 transition-opacity [--card-spacing:--spacing(5)]",
          repricing && "opacity-60",
        )}
      >
        <CardContent>
          <Totals
            currency={props.currency}
            locale={props.locale}
            {...totals}
            shippingLabel={collecting ? "Collection" : "Delivery"}
          />
        </CardContent>
      </Card>

      <FieldSet>
        <FieldLegend
          id={`${id}-pay-legend`}
          className="mb-2 font-display font-normal data-[variant=legend]:text-2xl"
        >
          Payment
        </FieldLegend>
        {paymentChoices.length > 0 ? <input type="hidden" name="paymentMethod" value={method} /> : null}
        {paymentChoices.length > 0 ? (
          <RadioGroup
            aria-labelledby={`${id}-pay-legend`}
            value={method}
            onValueChange={(v) =>
              setMethod(v === "offline" ? "offline" : v === "restricted" ? "restricted" : "card")
            }
          >
            {paymentChoices.map((c) => (
              <FieldLabel key={c.value} htmlFor={`${id}-pay-${c.value}`} className="bg-background text-base">
                <Field orientation="horizontal" className="items-center px-4! py-3.5!">
                  <RadioGroupItem value={c.value} id={`${id}-pay-${c.value}`} className="size-5" />
                  <FieldContent>
                    <FieldTitle className="text-base font-semibold">{c.label}</FieldTitle>
                    <FieldDescription>{c.note}</FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            ))}
          </RadioGroup>
        ) : (
          <Alert className="p-4">
            <AlertDescription className="text-base text-foreground">
              {restricted
                ? "Some items in your cart can't be paid for online yet, so this order can't be placed. Please contact us, or remove them to pay for the rest by card."
                : "Payments aren't set up yet, so orders can't be placed. Please try again soon."}
            </AlertDescription>
          </Alert>
        )}
        {cardOffered ? (
          <div ref={mountRef} hidden={method !== "card"} className="mt-2 min-h-[120px]" />
        ) : null}
      </FieldSet>

      <TurnstileWidget
        key={turnstileKey}
        siteKey={props.turnstileSiteKey}
        onToken={onToken}
        action="checkout"
        inputName="turnstileToken"
      />

      {message ? (
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/5 p-4 text-base">
          <AlertTitle className="font-bold">{message}</AlertTitle>
        </Alert>
      ) : null}

      {cardOffered || offlineOffered || restrictedOffered ? (
        <>
          <Button
            type="submit"
            size="2xl"
            shape="pill"
            className="w-full text-lg sm:w-auto sm:min-w-[280px]"
            disabled={busy || (method === "card" && !ready)}
          >
            {method === "offline"
              ? busy
                ? "Placing your order…"
                : `Place order, ${fmt(totals.totalMinor)} by ${(props.offlineLabel ?? "").toLowerCase()}`
              : busy
                ? method === "restricted"
                  ? "Opening the payment page…"
                  : "Paying…"
                : `Pay ${fmt(totals.totalMinor)}`}
          </Button>
          <p className="text-sm text-muted-foreground">
            {method === "offline"
              ? "Your order is saved now. We send it when your payment arrives."
              : props.holdMinutes > 0
                ? `After you pay you have ${props.holdMinutes} minutes to fix a typo or cancel, using the link in your confirmation email.`
                : "You'll get a confirmation email with a link to your order."}
          </p>
        </>
      ) : null}
    </form>
  );
}
