// Send an email about an order. A failure never undoes what the email is about: it is logged and put on the
// exceptions queue (once per order and kind), where staff can see it and send the message by hand.
import { exceptions, type StoreDb } from "@/db";
import { type EmailSender, type OutboundEmail, sendEmail } from "@/lib/auth/email";

export async function sendOrderEmail(
  db: StoreDb,
  about: { orderId: string; number: string; kind: "order_confirmation" | "order_shipped" },
  build: () => OutboundEmail,
  sender: EmailSender = sendEmail,
): Promise<boolean> {
  try {
    await sender(build());
    return true;
  } catch (err) {
    console.error(`Email ${about.kind} failed`, about.number, err);
    await db
      .insert(exceptions)
      .values({
        orderId: about.orderId,
        stage: "email",
        kind: `${about.kind}_failed`,
        message: `The ${about.kind.replace("_", " ")} email for ${about.number} was not sent: ${err instanceof Error ? err.message : "error"}`,
        dedupeKey: `email:${about.kind}:${about.orderId}`,
      })
      .onConflictDoNothing({ target: exceptions.dedupeKey });
    return false;
  }
}
