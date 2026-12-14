// "Sent as a gift" on the customer's order pages: the message they wrote, gift wrap and the gift receipt.
// The message is shown as plain text (React escapes it).
export function GiftNote({
  order,
}: {
  order: { gift: boolean; giftMessage: string | null; giftWrap: boolean; giftReceipt: boolean };
}) {
  if (!order.gift) return null;
  const extras = [
    order.giftWrap ? "gift wrapped" : null,
    order.giftReceipt ? "with a gift receipt (no prices on the packing slip)" : null,
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-1 pt-4 text-[15px]">
      <p className="font-semibold">Sent as a gift{extras.length > 0 ? `, ${extras.join(", ")}` : ""}</p>
      {order.giftMessage ? (
        <p className="break-words whitespace-pre-line text-muted-foreground">
          &ldquo;{order.giftMessage}&rdquo;
        </p>
      ) : null}
    </div>
  );
}
