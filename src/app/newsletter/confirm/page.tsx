import type { Metadata } from "next";
import { CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { NEWSLETTER_CONSENT_TEXT } from "@/lib/newsletter/text";
import { shop } from "@/shop.config";
import { NewsletterTokenForm } from "../forms";

export const instant = false;

export const metadata: Metadata = { title: "Confirm your newsletter sign-up" };

export default async function ConfirmNewsletterPage({ searchParams }: PageProps<"/newsletter/confirm">) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && token.length > 0 && token.length <= 200;
  return (
    <>
      <CardHeader className="w-full">
        <h1 className="text-[clamp(28px,4vw,36px)] leading-tight">Confirm your sign-up</h1>
        <CardDescription className="text-base">
          {valid
            ? `Press the button to get news and offers from ${shop.name}.`
            : "This link is incomplete. Open it again from the email we sent you."}
        </CardDescription>
      </CardHeader>
      {valid ? (
        <CardContent className="flex w-full flex-col gap-4">
          <p className="text-sm text-muted-foreground">{NEWSLETTER_CONSENT_TEXT}</p>
          <NewsletterTokenForm kind="confirm" token={token} />
        </CardContent>
      ) : null}
    </>
  );
}
