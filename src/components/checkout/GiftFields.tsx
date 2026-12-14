"use client";
// Gift options at checkout (src/lib/gifts): "This is a gift", a message, gift wrap at the market's price and
// a gift receipt (no prices on the packing slip). Only shown when the market offers them and the cart may be
// sent as a gift; prepareCheckout checks every choice again, and the message, on the server.
import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { GIFT_MESSAGE_MAX } from "@/lib/gifts/rules";

export type GiftOffer = {
  /** Gift wrap's price, formatted ("€3.50", "Free"); null: no gift wrap for this cart. */
  wrapPrice: string | null;
  /** Why gift wrap can't be had for this cart ("The big rug can't be gift wrapped"), if that is why. */
  wrapNote: string | null;
};

export function GiftFields({
  idPrefix,
  offer,
  errors,
  onWrapChange,
}: {
  idPrefix: string;
  offer: GiftOffer;
  errors: { giftMessage?: string; giftWrap?: string };
  onWrapChange: (wrap: boolean) => void;
}) {
  const [gift, setGift] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [length, setLength] = useState(0);
  const toggleGift = (on: boolean) => {
    setGift(on);
    if (!on && wrap) {
      setWrap(false);
      onWrapChange(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <Field orientation="horizontal" className="items-start gap-3">
        <Checkbox
          id={`${idPrefix}-isGift`}
          name="isGift"
          value="on"
          checked={gift}
          onCheckedChange={(v) => toggleGift(v === true)}
          className="mt-1 size-5"
        />
        <FieldLabel htmlFor={`${idPrefix}-isGift`} className="text-base font-normal">
          This is a gift
        </FieldLabel>
      </Field>
      {gift ? (
        <div className="flex flex-col gap-4 pl-8">
          <Field data-invalid={errors.giftMessage ? true : undefined}>
            <FieldLabel htmlFor={`${idPrefix}-giftMessage`} className="text-base font-bold">
              Gift message <span className="font-normal text-muted-foreground">(optional)</span>
            </FieldLabel>
            <Textarea
              id={`${idPrefix}-giftMessage`}
              name="giftMessage"
              rows={3}
              maxLength={GIFT_MESSAGE_MAX}
              onInput={(e) => setLength(e.currentTarget.value.length)}
              aria-invalid={errors.giftMessage ? true : undefined}
              aria-describedby={`${idPrefix}-giftMessage-help`}
              className="bg-background text-lg md:text-lg"
            />
            <FieldDescription id={`${idPrefix}-giftMessage-help`}>
              {errors.giftMessage ? (
                <span className="font-bold text-destructive">{errors.giftMessage}</span>
              ) : (
                `We print it on the packing slip. ${GIFT_MESSAGE_MAX - length} characters left.`
              )}
            </FieldDescription>
          </Field>
          {offer.wrapPrice ? (
            <Field orientation="horizontal" className="items-start gap-3">
              <Checkbox
                id={`${idPrefix}-giftWrap`}
                name="giftWrap"
                value="on"
                checked={wrap}
                onCheckedChange={(v) => {
                  setWrap(v === true);
                  onWrapChange(v === true);
                }}
                className="mt-1 size-5"
              />
              <FieldLabel htmlFor={`${idPrefix}-giftWrap`} className="text-base font-normal">
                Gift wrap it ({offer.wrapPrice})
              </FieldLabel>
            </Field>
          ) : offer.wrapNote ? (
            <p className="text-base text-muted-foreground">{offer.wrapNote}</p>
          ) : null}
          {errors.giftWrap ? <p className="font-bold text-destructive">{errors.giftWrap}</p> : null}
          <Field orientation="horizontal" className="items-start gap-3">
            <Checkbox
              id={`${idPrefix}-giftReceipt`}
              name="giftReceipt"
              value="on"
              defaultChecked
              className="mt-1 size-5"
            />
            <FieldLabel htmlFor={`${idPrefix}-giftReceipt`} className="text-base font-normal">
              Gift receipt: leave the prices off the packing slip
            </FieldLabel>
          </Field>
        </div>
      ) : null}
    </div>
  );
}
