// The returns page's "Changing your order": whether the customer can fix or cancel an order themselves for a
// while after paying (the change window, set in the admin under Settings, Orders). Read per request inside a
// Suspense boundary, so the rest of the page stays a static shell.
import { connection } from "next/server";
import { getDb } from "@/lib/db";
import { getChangeWindowMinutes, minutesText } from "@/lib/orders/change-window";
import { Email, P } from "./LegalPage";

export async function ChangeOrderNote() {
  await connection();
  const minutes = await getChangeWindowMinutes(getDb());
  return minutes > 0 ? (
    <P>
      For {minutesText(minutes)} after you pay you can fix your delivery details or cancel the order yourself
      from the order page. After that, write to <Email /> and we will help if the order hasn't been sent yet.
    </P>
  ) : (
    <P>
      To change or cancel an order, write to <Email /> as soon as you can. We can help if it hasn't been sent
      yet.
    </P>
  );
}
