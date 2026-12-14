"use client";
// "Find your address": the customer types the start of an address, picks a match, and the address fields
// below fill in (they stay editable). Lookups go to the shop's own routes (/api/address/*), never straight
// to a provider, so no outside script loads and the page's Content-Security-Policy is unchanged. Shown only
// when the shop has turned address lookup on (src/lib/address-lookup).
//
// An accessible combobox (Base UI Autocomplete: arrow keys, Enter, Escape, screen-reader announcements).
// "Enter it yourself" is always there, and any refusal (off, busy, slow) leaves the form to be typed in.
import { Autocomplete } from "@base-ui/react/autocomplete";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export type FoundAddress = {
  line1: string;
  line2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
};

type Suggestion = { id: string; main: string; secondary: string };

/** Wait this long after the last keystroke before asking. */
const DEBOUNCE_MS = 250;
/** The server answers nothing below this; don't ask. */
const MIN_CHARS = 3;

type Answer<T> = { ok: true } & T;

async function post<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Answer<T> | { ok: false; reason: string }> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
      cache: "no-store",
    });
    const data = (await res.json().catch(() => null)) as (Answer<T> | { ok: false; reason: string }) | null;
    return data ?? { ok: false, reason: "unavailable" };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return { ok: false, reason: "aborted" };
    return { ok: false, reason: "unavailable" };
  }
}

const newSession = () => crypto.randomUUID();

export function AddressLookup({
  market,
  currentCountry,
  onFound,
  onManual,
  controlClass,
}: {
  market: string;
  /** The country picked on the form (when there is a choice), to search only there. */
  currentCountry: () => string;
  onFound: (address: FoundAddress) => void;
  /** Move the customer to the first address field. */
  onManual: () => void;
  controlClass?: string;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Suggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [filling, setFilling] = useState(false);
  /** Once the lookup is refused for good (off, limits), it is hidden and the form is typed in. */
  const [stopped, setStopped] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const session = useRef<string | null>(null);

  useEffect(() => {
    const q = query.replace(/\s+/g, " ").trim();
    if (q.length < MIN_CHARS || stopped) {
      setItems([]);
      setSearching(false);
      return;
    }
    const ctl = new AbortController();
    setSearching(true);
    const timer = setTimeout(async () => {
      session.current ??= newSession();
      const r = await post<{ suggestions: Suggestion[] }>(
        "/api/address/autocomplete",
        { market, input: q, sessionToken: session.current, country: currentCountry() },
        ctl.signal,
      );
      if (ctl.signal.aborted) return;
      setSearching(false);
      if (r.ok) {
        setItems(r.suggestions);
        return;
      }
      setItems([]);
      if (r.reason === "unavailable") {
        setNote("Address search isn't answering right now. Enter your address below.");
      } else if (r.reason !== "aborted") {
        setStopped(true);
        setNote(r.reason === "off" ? null : "Address search isn't available. Enter your address below.");
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [query, market, currentCountry, stopped]);

  async function pick(s: Suggestion) {
    setFilling(true);
    const r = await post<{ address: FoundAddress }>("/api/address/details", {
      market,
      id: s.id,
      sessionToken: session.current ?? newSession(),
    });
    // The session ends with the details call: the next search starts a new one.
    session.current = null;
    setFilling(false);
    if (r.ok) {
      onFound(r.address);
      setQuery("");
      setItems([]);
      setNote("Address filled in below. Check it, and add a flat or unit number if it needs one.");
      return;
    }
    setNote(
      r.reason === "outside"
        ? "We don't deliver to that address from this part of the shop."
        : "We couldn't fetch that address. Enter it below.",
    );
    if (r.reason === "limited" || r.reason === "off") setStopped(true);
  }

  if (stopped && !note) return null;

  const status = searching
    ? "Searching…"
    : query.trim().length >= MIN_CHARS && items.length === 0
      ? "No matches. Keep typing, or enter your address below."
      : null;

  return (
    <Field>
      {stopped ? null : (
        <>
          <FieldLabel htmlFor={`${id}-find`} className="text-base font-bold">
            Find your address
          </FieldLabel>
          <Autocomplete.Root
            items={items}
            value={query}
            onValueChange={(v, details) => {
              // Picking an item is handled by its onClick; only typing starts a search.
              if (details.reason === "item-press") return;
              setQuery(v);
              setNote(null);
            }}
            itemToStringValue={(s: Suggestion) => [s.main, s.secondary].filter(Boolean).join(", ")}
            filter={null}
          >
            <div className="relative">
              <Autocomplete.Input
                id={`${id}-find`}
                render={<Input />}
                placeholder="Start typing your address or postcode"
                autoComplete="off"
                spellCheck={false}
                aria-describedby={`${id}-find-help`}
                aria-busy={searching || filling || undefined}
                onKeyDown={(e) => {
                  // Enter picks a match; it must never submit the checkout form.
                  if (e.key === "Enter") e.preventDefault();
                }}
                className={cn(controlClass, "pr-10")}
              />
              {searching || filling ? (
                <Spinner className="absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground" />
              ) : null}
            </div>
            <Autocomplete.Portal hidden={!status && items.length === 0}>
              <Autocomplete.Positioner className="isolate z-50 outline-hidden" sideOffset={4} align="start">
                <Autocomplete.Popup
                  className="w-(--anchor-width) max-w-(--available-width) overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10"
                  aria-busy={searching || undefined}
                >
                  <div className="max-h-[min(var(--available-height),22rem)] overflow-y-auto overscroll-contain p-1">
                    <Autocomplete.Status>
                      {status ? (
                        <div className="px-3 py-2 text-base text-muted-foreground">{status}</div>
                      ) : null}
                    </Autocomplete.Status>
                    <Autocomplete.List>
                      {(s: Suggestion) => (
                        <Autocomplete.Item
                          key={s.id}
                          value={s}
                          onClick={() => void pick(s)}
                          className="flex cursor-default flex-col rounded-md px-3 py-2 text-base outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                        >
                          <span className="font-medium">{s.main}</span>
                          {s.secondary ? (
                            <span className="text-sm text-muted-foreground">{s.secondary}</span>
                          ) : null}
                        </Autocomplete.Item>
                      )}
                    </Autocomplete.List>
                  </div>
                </Autocomplete.Popup>
              </Autocomplete.Positioner>
            </Autocomplete.Portal>
          </Autocomplete.Root>
        </>
      )}
      <FieldDescription id={`${id}-find-help`} className="flex flex-wrap items-center gap-x-2">
        <span aria-live="polite">{note ?? "Pick your address from the list, or"}</span>
        {note ? null : (
          <Button type="button" variant="link" className="h-auto p-0 text-base" onClick={onManual}>
            enter it yourself
          </Button>
        )}
      </FieldDescription>
    </Field>
  );
}
