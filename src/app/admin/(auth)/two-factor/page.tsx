import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { beginTotpEnrolment } from "@/lib/auth/admin/service";
import { getCurrentAdminSession, readAdminCookie, requestMeta } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { TotpForm } from "./totp-form";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function AdminTwoFactorPage() {
  const session = await getCurrentAdminSession();
  if (!session) redirect("/admin/sign-in");
  if (session.stage === "active") redirect("/admin");

  // First sign-in: enrolment is mandatory before anything else in the admin works.
  let enrolment: { secret: string; qr: string } | null = null;
  if (!session.enrolled) {
    const token = await readAdminCookie();
    const e = token ? await beginTotpEnrolment(getDb(), token, await requestMeta()) : null;
    if (!e) redirect("/admin/sign-in");
    enrolment = { secret: e.secret, qr: await QRCode.toDataURL(e.uri, { margin: 1, width: 220 }) };
  }

  return (
    <Card>
      <CardHeader>
        <h1 data-slot="card-title" className="font-heading text-xl leading-snug font-semibold">
          {enrolment ? "Set up your authenticator" : "Enter your code"}
        </h1>
        <CardDescription>
          {enrolment
            ? "Scan this with an authenticator app (1Password, Google Authenticator, Authy), then enter the code it shows."
            : `Open your authenticator app for ${session.admin.email}.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {enrolment ? (
          <div className="flex flex-col items-center gap-3 text-sm">
            {/* biome-ignore lint/performance/noImgElement: data URL, no optimisation needed */}
            <img src={enrolment.qr} alt="Authenticator QR code" width={220} height={220} />
            <p>
              Or enter this key by hand: <code className="break-all">{enrolment.secret}</code>
            </p>
          </div>
        ) : null}
        <TotpForm />
      </CardContent>
    </Card>
  );
}
