// "On its way" emails after shipments leave: one per shipment, listing what is in that parcel, sent at most
// once per shipment (sendShipmentEmail). Each carries a fresh link to the order (the one from the
// confirmation email may have expired), so the earlier link stops working. Run after the commit that
// shipped them; a failed email is on the exceptions queue and never undoes the shipment.
import type { StoreDb } from "@/db";
import { type EmailSender, sendEmail } from "@/lib/auth/email";
import { orderLink } from "@/lib/email/order-confirmation";
import { sendShipmentEmail } from "@/lib/email/shipment";
import { issueGuestAccessToken } from "@/lib/orders/access";

export async function emailShippedShipments(
  db: StoreDb,
  fulfilmentIds: readonly string[],
  sender: EmailSender = sendEmail,
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (const id of fulfilmentIds) {
    const r = await sendShipmentEmail(
      db,
      id,
      async (tx, o) => {
        const { token } = await issueGuestAccessToken(tx, o.id);
        return orderLink(o.market, o.number, token);
      },
      sender,
    );
    if (r === "sent") sent += 1;
    if (r === "failed") failed += 1;
  }
  return { sent, failed };
}
