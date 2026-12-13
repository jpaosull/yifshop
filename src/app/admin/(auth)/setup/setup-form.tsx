"use client";
import { ArrowRightIcon, MailCheckIcon } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { type SetupState, setupOwnerAction } from "./actions";

const NEXT_STEPS = [
  {
    title: "Make it your shop",
    body: "Put the shop's name, seller and contact details in src/shop.config.ts, or ask Claude to do it.",
  },
  { title: "Add products", body: "In the admin under Catalogue, or ask Claude to add them." },
  { title: "Connect Stripe", body: "Add your Stripe keys so customers can pay by card." },
  { title: "Check before launch", body: "Run pnpm launch:check to see what is still missing." },
];

export function SetupForm({ tokenRequired, initialToken }: { tokenRequired: boolean; initialToken: string }) {
  const [state, action, pending] = useActionState(setupOwnerAction, { ok: false } as SetupState);
  const err = (k: string) => state.fieldErrors?.[k]?.[0];

  if (state.ok) {
    return (
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <h1 data-slot="card-title" className="font-heading text-xl leading-snug font-semibold">
              Check your email
            </h1>
            <CardDescription>
              You&apos;re the owner of this shop. We sent a sign-in link to {state.email}. Open it, then set
              up your authenticator app to finish signing in. Running locally? The link is in the terminal.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Alert role="status">
              <MailCheckIcon />
              <AlertDescription>The link works once and expires in 15 minutes.</AlertDescription>
            </Alert>
          </CardContent>
          <CardFooter>
            <Button variant="outline" className="w-full" nativeButton={false} render={<Link href="/admin" />}>
              Go to the admin
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          </CardFooter>
        </Card>
        <Card size="sm">
          <CardHeader>
            <h2 data-slot="card-title" className="font-heading text-sm leading-snug font-semibold">
              Next steps
            </h2>
          </CardHeader>
          <CardContent>
            <ol className="flex flex-col gap-3 text-sm">
              {NEXT_STEPS.map((s, i) => (
                <li key={s.title} className="flex gap-3">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums">
                    {i + 1}
                  </span>
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium">{s.title}</span>
                    <span className="text-muted-foreground">{s.body}</span>
                  </span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <h1 data-slot="card-title" className="font-heading text-xl leading-snug font-semibold">
          Set up your shop
        </h1>
        <CardDescription>
          Create the owner account. We&apos;ll email you a sign-in link, then you&apos;ll set up an
          authenticator app.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action}>
          <FieldGroup>
            <Field data-invalid={err("name") ? true : undefined}>
              <FieldLabel htmlFor="setup-name">Your name</FieldLabel>
              <Input
                id="setup-name"
                name="name"
                required
                autoComplete="name"
                maxLength={100}
                defaultValue={state.values?.name}
                aria-invalid={err("name") ? true : undefined}
              />
              {err("name") ? <FieldError>{err("name")}</FieldError> : null}
            </Field>
            <Field data-invalid={err("email") ? true : undefined}>
              <FieldLabel htmlFor="setup-email">Email</FieldLabel>
              <Input
                id="setup-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                maxLength={254}
                defaultValue={state.values?.email}
                aria-invalid={err("email") ? true : undefined}
              />
              <FieldDescription>The sign-in link goes here. Check it carefully.</FieldDescription>
              {err("email") ? <FieldError>{err("email")}</FieldError> : null}
            </Field>
            {tokenRequired ? (
              <Field data-invalid={err("token") ? true : undefined}>
                <FieldLabel htmlFor="setup-token">Setup token</FieldLabel>
                <Input
                  id="setup-token"
                  name="token"
                  type="password"
                  required
                  autoComplete="off"
                  maxLength={512}
                  defaultValue={initialToken}
                  aria-invalid={err("token") ? true : undefined}
                />
                <FieldDescription>The SETUP_TOKEN value set for this deployment.</FieldDescription>
                {err("token") ? <FieldError>{err("token")}</FieldError> : null}
              </Field>
            ) : null}
            <Button type="submit" disabled={pending} className="w-full">
              {pending ? <Spinner data-icon="inline-start" /> : null}
              Create owner and email me a link
            </Button>
            {state.message ? (
              <Alert variant="destructive">
                <AlertDescription>{state.message}</AlertDescription>
              </Alert>
            ) : null}
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
