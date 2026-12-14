"use client";
// "Are you N or over?" A modal question with two equal answers: no pre-selected choice, no small print, no
// way round it but an answer. Yes is remembered in a cookie (confirmAgeAction); No goes to a polite page.
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { confirmAgeAction } from "@/modules/age-restricted/actions";

export function AgeGateDialog({ market, age }: { market: string; age: number }) {
  const router = useRouter();
  // Opened once the page has hydrated: a modal marks the rest of the page inert, which must not happen
  // while React is still matching the server's HTML.
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(true), []);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog open={open}>
      <AlertDialogContent className="data-[size=default]:max-w-md data-[size=default]:sm:max-w-md p-6">
        <AlertDialogHeader>
          <AlertDialogTitle className="font-display text-2xl">Are you {age} or over?</AlertDialogTitle>
          <AlertDialogDescription className="text-base">
            Some of what we sell is only for people aged {age} or over. We&apos;ll also ask for your date of
            birth at checkout.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failed ? (
          <p role="alert" className="text-sm font-semibold text-destructive">
            That didn&apos;t work. Please try again.
          </p>
        ) : null}
        <AlertDialogFooter className="gap-3 sm:justify-stretch">
          <Button
            size="xl"
            shape="pill"
            className="flex-1"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const r = await confirmAgeAction({ market });
                if (r.ok) setOpen(false);
                else setFailed(true);
              })
            }
          >
            Yes, I&apos;m {age} or over
          </Button>
          <Button
            size="xl"
            shape="pill"
            variant="outline"
            className="flex-1"
            disabled={pending}
            onClick={() => router.push("/m/age-restricted")}
          >
            No
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
