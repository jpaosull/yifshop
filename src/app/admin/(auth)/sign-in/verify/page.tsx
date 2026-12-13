import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { consumeAdminLinkAction } from "../../actions";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

// Landing page for the emailed link. Spending the link needs a button press (POST), so mail scanners that
// prefetch links can't use it up.
export default async function AdminVerifyPage({ searchParams }: PageProps<"/admin/sign-in/verify">) {
  const sp = await searchParams;
  const token = typeof sp.token === "string" ? sp.token : "";
  return (
    <Card>
      <CardHeader>
        <h1 data-slot="card-title" className="font-heading text-xl leading-snug font-semibold">
          Continue signing in
        </h1>
      </CardHeader>
      <CardContent>
        <form action={consumeAdminLinkAction}>
          <input type="hidden" name="token" value={token} />
          <Button type="submit" className="w-full">
            Continue
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
