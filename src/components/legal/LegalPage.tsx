import type { ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { shop } from "@/shop.config";

/**
 * The reminder at the top of every legal page. It disappears when `legal.reviewed` is true in
 * src/shop.config.ts, so removing it is one line, after the pages have been checked.
 */
export function TemplateNotice() {
  if (shop.legal.reviewed) return null;
  return (
    <Alert role="note">
      <AlertTitle>Template: have this checked before launch</AlertTitle>
      <AlertDescription>
        This page is a starting point filled in from the shop's settings, not legal advice. Have it checked
        for the countries you sell in, change what doesn't match how you work, then set{" "}
        <code>legal.reviewed</code> to true in <code>src/shop.config.ts</code> to remove this note.
      </AlertDescription>
    </Alert>
  );
}

/** Shell for a legal page: the trail, title, the template note, the last-updated line, then the text. */
export function LegalPage({
  title,
  breadcrumbs,
  children,
}: {
  title: string;
  breadcrumbs?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main id="main" className="mx-auto flex w-full max-w-[760px] flex-col gap-6 px-4 py-10 sm:px-6 sm:py-14">
      {breadcrumbs ? <div className="-mb-6">{breadcrumbs}</div> : null}
      <TemplateNotice />
      <header className="flex flex-col gap-2">
        <h1 className="text-[clamp(32px,5vw,48px)] leading-none">{title}</h1>
        <p className="text-sm text-muted-foreground">Last updated {shop.legal.updated}</p>
      </header>
      <div className="flex flex-col gap-4 text-base leading-relaxed">{children}</div>
    </main>
  );
}

export function H2({ children }: { children: ReactNode }) {
  return <h2 className="mt-4 text-xl font-semibold text-foreground">{children}</h2>;
}

export function P({ children }: { children: ReactNode }) {
  return <p className="text-foreground">{children}</p>;
}

export function List({ children }: { children: ReactNode }) {
  return <ul className="flex list-disc flex-col gap-1.5 pl-6 text-foreground">{children}</ul>;
}

export function Email() {
  return (
    <a href={`mailto:${shop.supportEmail}`} className="underline underline-offset-4">
      {shop.supportEmail}
    </a>
  );
}
