"use client";
// Quantity stepper and Remove for one cart line. Plain forms posting to the cart Server Actions, so they
// work before JavaScript loads; with JavaScript the new quantity shows at once while the server catches up.
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { removeCartLineAction, updateCartLineAction } from "@/lib/cart/actions";
import { MAX_QUANTITY } from "@/lib/cart/limits";
import { cn } from "@/lib/utils";

type LineProps = { market: string; lineId: string; title: string };

function Hidden({ market, lineId }: { market: string; lineId: string }) {
  return (
    <>
      <input type="hidden" name="market" value={market} />
      <input type="hidden" name="lineId" value={lineId} />
    </>
  );
}

function Stepper({ quantity, title, canChange }: { quantity: number; title: string; canChange: boolean }) {
  const { pending, data } = useFormStatus();
  const asked = pending ? Number(data?.get("quantity")) : Number.NaN;
  const shown = Number.isInteger(asked) && asked >= 1 ? asked : quantity;
  return (
    <div
      className={cn(
        "inline-flex h-11 items-center rounded-full border border-input bg-background px-0.5",
        pending && "opacity-80",
      )}
    >
      <Button
        type="submit"
        name="quantity"
        value={shown - 1}
        variant="ghost"
        shape="pill"
        className="size-10 text-xl leading-none"
        disabled={!canChange || pending || shown <= 1}
        aria-label={`One fewer: ${title}`}
      >
        <span aria-hidden="true">−</span>
      </Button>
      <output
        aria-live="polite"
        aria-atomic="true"
        className="min-w-8 text-center text-base font-semibold tabular-nums"
      >
        <span className="sr-only">Quantity </span>
        {shown}
      </output>
      <Button
        type="submit"
        name="quantity"
        value={shown + 1}
        variant="ghost"
        shape="pill"
        className="size-10 text-xl leading-none"
        disabled={!canChange || pending || shown >= MAX_QUANTITY}
        aria-label={`One more: ${title}`}
      >
        <span aria-hidden="true">+</span>
      </Button>
    </div>
  );
}

export function QuantityStepper(props: LineProps & { quantity: number; canChange?: boolean }) {
  return (
    <form action={updateCartLineAction} aria-label={`Quantity of ${props.title}`}>
      <Hidden market={props.market} lineId={props.lineId} />
      <Stepper quantity={props.quantity} title={props.title} canChange={props.canChange ?? true} />
    </form>
  );
}

function RemoveSubmit({ title }: { title: string }) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      variant="link"
      disabled={pending}
      className="h-11 px-1 text-[15px] font-semibold text-muted-foreground underline hover:text-foreground"
    >
      {pending ? "Removing…" : "Remove"}
      <span className="sr-only"> {title}</span>
    </Button>
  );
}

export function RemoveLine(props: LineProps) {
  return (
    <form action={removeCartLineAction}>
      <Hidden market={props.market} lineId={props.lineId} />
      <RemoveSubmit title={props.title} />
    </form>
  );
}
