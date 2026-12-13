import type { Metadata } from "next";
import { CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { shop } from "@/shop.config";
import { NewsletterTokenForm } from "../forms";

export const instant = false;

export const metadata: Metadata = { title: "Unsubscribe" };

export default async function UnsubscribePage({ searchParams }: PageProps<"/newsletter/unsubscribe">) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && token.length > 0 && token.length <= 200;
  return (
    <>
      <CardHeader className="w-full">
        <h1 className="text-[clamp(28px,4vw,36px)] leading-tight">Unsubscribe</h1>
        <CardDescription className="text-base">
          {valid ? (
            `Stop getting news and offers from ${shop.name}. Emails about your orders still come.`
          ) : (
            <>
              This link is incomplete. Open it again from the email, or write to{" "}
              <a
                href={`mailto:${shop.supportEmail}`}
                className="text-foreground underline underline-offset-4"
              >
                {shop.supportEmail}
              </a>{" "}
              and we&apos;ll unsubscribe you.
            </>
          )}
        </CardDescription>
      </CardHeader>
      {valid ? (
        <CardContent className="w-full">
          <NewsletterTokenForm kind="unsubscribe" token={token} />
        </CardContent>
      ) : null}
    </>
  );
}
