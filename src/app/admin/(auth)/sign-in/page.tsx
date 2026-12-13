import { redirect } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { adminExists } from "@/lib/auth/admin/setup";
import { getDb } from "@/lib/db";
import { env } from "@/lib/security/env";
import { RequestLinkForm } from "./request-link-form";

const ERRORS: Record<string, string> = {
  link: "That sign-in link has expired or was already used. Request a new one.",
  totp: "Too many wrong codes. Request a new sign-in link.",
};

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function AdminSignInPage({ searchParams }: PageProps<"/admin/sign-in">) {
  const sp = await searchParams;
  // A fresh deployment has nobody to sign in yet: make the first owner instead.
  if (!(await adminExists(getDb()))) redirect("/admin/setup");
  const error = typeof sp.error === "string" ? ERRORS[sp.error] : undefined;
  return (
    <Card>
      <CardHeader>
        <h1 data-slot="card-title" className="font-heading text-xl leading-snug font-semibold">
          Admin sign-in
        </h1>
        <CardDescription>
          We&apos;ll email you a one-time link. You&apos;ll then need your authenticator app.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <RequestLinkForm turnstileSiteKey={env.turnstileSiteKey()} />
      </CardContent>
    </Card>
  );
}
