import Link from "next/link";
import { Alert, AlertDescription } from "@/components/ui/alert";

/**
 * Under a cart or checkout that holds a subscription. Subscriptions are managed (skipped, paused, cancelled)
 * from an account, so the buyer must be signed in with a confirmed email; until then this says so and links
 * to sign in, coming back to `returnTo`.
 */
export function SubscriptionNote({ signedIn, returnTo }: { signedIn: boolean; returnTo: string }) {
  return (
    <Alert className="rounded-xl p-4">
      <AlertDescription className="text-[15px] leading-snug text-foreground">
        {signedIn ? (
          <>
            Each later delivery is charged to the card you pay with today, at the subscription price shown,
            which stays the same for as long as you subscribe. Sale prices and discount codes apply to this
            first order only. Skip, pause or cancel any time from your account.
          </>
        ) : (
          <>
            Subscriptions are managed from your account, so please{" "}
            <Link
              href={`/sign-in?next=${encodeURIComponent(returnTo)}`}
              className="font-semibold underline underline-offset-4"
            >
              sign in
            </Link>{" "}
            with a confirmed email before you pay.
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}
