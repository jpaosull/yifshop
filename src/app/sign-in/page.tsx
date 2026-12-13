import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PANEL } from "@/components/layout/panel";
import { SiteChrome } from "@/components/layout/SiteChrome";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { customerSignInOptions } from "@/lib/auth/customer-config";
import { safeNextPath } from "@/lib/orders/format";
import { SignInForm } from "./sign-in-form";

// Rendered per request (strict nonce CSP; reads the session), so no static shell.
export const instant = false;

export const metadata: Metadata = { title: "Sign in", robots: { index: false } };

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const sp = await searchParams;
  const next = safeNextPath(typeof sp.next === "string" ? sp.next : null);
  if (await getCurrentCustomer()) redirect(next);
  const options = customerSignInOptions();

  return (
    <SiteChrome>
      <main id="main" className="w-full px-4 py-10 sm:px-6 sm:py-16">
        <Card className={`mx-auto w-full max-w-[440px] ${PANEL} sm:[--card-spacing:--spacing(8)]`}>
          <CardHeader>
            <h1 className="text-[clamp(30px,4vw,40px)] leading-none">Sign in</h1>
            <CardDescription className="mt-2 text-base">
              See your orders and where they are. No password needed.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SignInForm next={next} options={options} />
          </CardContent>
        </Card>
      </main>
    </SiteChrome>
  );
}
