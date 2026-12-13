import type { Metadata } from "next";
import { CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { shop } from "@/shop.config";
import { LeaveWaitlistForm } from "./form";

export const instant = false;

export const metadata: Metadata = { title: "Unsubscribe" };

export default async function WaitlistUnsubscribePage({ searchParams }: PageProps<"/waitlist/unsubscribe">) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && token.length > 0 && token.length <= 200;
  return (
    <>
      <CardHeader className="w-full">
        <h1 className="text-[clamp(28px,4vw,36px)] leading-tight">Unsubscribe</h1>
        <CardDescription className="text-base">
          {valid ? (
            `Delete your sign-up, so ${shop.name} won't email you when it is available.`
          ) : (
            <>
              This link is incomplete. Open it again from the email, or write to{" "}
              <a
                href={`mailto:${shop.supportEmail}`}
                className="text-foreground underline underline-offset-4"
              >
                {shop.supportEmail}
              </a>{" "}
              and we&apos;ll take you off the list.
            </>
          )}
        </CardDescription>
      </CardHeader>
      {valid ? (
        <CardContent className="w-full">
          <LeaveWaitlistForm token={token} />
        </CardContent>
      ) : null}
    </>
  );
}
