"use client";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { customerAuthClient } from "@/lib/auth/customer-client";
import { TurnstileWidget } from "@/lib/security/turnstile-widget";

type Options = { google: boolean; apple: boolean; passkey: boolean; turnstileSiteKey: string | null };

export function SignInForm({ next, options }: { next: string; options: Options }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const onToken = useCallback((t: string | null) => setCaptcha(t), []);

  async function sendLink(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    setMessage(null);
    const { error } = await customerAuthClient.signIn.magicLink({
      email,
      callbackURL: next,
      errorCallbackURL: "/sign-in?error=link",
      fetchOptions: captcha ? { headers: { "x-captcha-response": captcha } } : undefined,
    });
    if (error) {
      setState("error");
      setMessage(
        error.status === 429
          ? "Too many attempts. Please wait a minute and try again."
          : "We couldn't send the link. Please try again.",
      );
      return;
    }
    setState("sent");
  }

  async function social(provider: "google" | "apple") {
    await customerAuthClient.signIn.social({
      provider,
      callbackURL: next,
      errorCallbackURL: "/sign-in?error=social",
    });
  }

  async function withPasskey() {
    const res = await customerAuthClient.signIn.passkey();
    if (res?.error) {
      setMessage("Passkey sign-in didn't work. Try the email link instead.");
      return;
    }
    router.push(next);
    router.refresh();
  }

  if (state === "sent") {
    return (
      <Alert role="status" className="rounded-xl bg-muted">
        <AlertDescription className="text-sm text-foreground">
          Check your inbox: we sent a sign-in link to <strong>{email}</strong>. It works once and expires in
          10 minutes.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {options.google ? (
        <Button type="button" variant="outline" size="xl" shape="pill" onClick={() => social("google")}>
          Continue with Google
        </Button>
      ) : null}
      {options.apple ? (
        <Button type="button" variant="outline" size="xl" shape="pill" onClick={() => social("apple")}>
          Continue with Apple
        </Button>
      ) : null}
      {options.passkey ? (
        <Button type="button" variant="outline" size="xl" shape="pill" onClick={withPasskey}>
          Use a passkey
        </Button>
      ) : null}

      <form onSubmit={sendLink} className="mt-4">
        <FieldGroup className="gap-3">
          <Field>
            <FieldLabel htmlFor="email" className="text-sm font-semibold">
              Or get a sign-in link by email
            </FieldLabel>
            <Input
              id="email"
              type="email"
              required
              autoComplete="email"
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-12 bg-background"
            />
          </Field>
          <TurnstileWidget siteKey={options.turnstileSiteKey} onToken={onToken} action="customer-sign-in" />
          <Button
            type="submit"
            size="xl"
            shape="pill"
            disabled={state === "sending" || (options.turnstileSiteKey !== null && !captcha)}
          >
            {state === "sending" ? "Sending…" : "Email me a link"}
          </Button>
        </FieldGroup>
      </form>
      {message ? (
        <Alert variant="destructive">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
