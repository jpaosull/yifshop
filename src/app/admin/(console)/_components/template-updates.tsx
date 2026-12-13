"use client";
import { ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { UpdateCheck } from "@/lib/template/update-check";
import { checkForUpdatesAction } from "./update-check-action";

/** Template version and the "Check for updates" button, inside the "About this shop" card. */
export function TemplateUpdates({ version, workflowUrl }: { version: string; workflowUrl: string | null }) {
  const [result, setResult] = useState<UpdateCheck | null>(null);
  const [pending, startTransition] = useTransition();
  const check = () =>
    startTransition(async () => {
      setResult(await checkForUpdatesAction());
    });

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          Template version <span className="font-medium tabular-nums">{version}</span>
        </p>
        <Button variant="outline" size="sm" onClick={check} disabled={pending}>
          {pending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
          Check for updates
        </Button>
      </div>
      <div aria-live="polite" className="contents">
        {result && !result.ok ? (
          <Alert>
            <AlertDescription>{result.message}</AlertDescription>
          </Alert>
        ) : null}
        {result?.ok && !result.updateAvailable ? (
          <Alert>
            <AlertDescription>
              You&apos;re up to date. The latest release is {result.latest.version}.
            </AlertDescription>
          </Alert>
        ) : null}
        {result?.ok && result.updateAvailable ? (
          <Alert>
            <AlertTitle>Version {result.latest.version} is available</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <p>
                {result.latest.name}.{" "}
                <a href={result.latest.url} target="_blank" rel="noreferrer" className="underline">
                  See what&apos;s new
                </a>
                .
              </p>
              <p>
                To take it, run the <span className="font-medium">Update shop</span> workflow in your GitHub
                repository. It opens a pull request with the new version; merging it deploys the update.
              </p>
              {workflowUrl ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  nativeButton={false}
                  render={<a href={workflowUrl} target="_blank" rel="noreferrer" />}
                >
                  Open the update workflow
                  <ExternalLinkIcon data-icon="inline-end" />
                </Button>
              ) : (
                <p className="text-muted-foreground">
                  In your repository on GitHub: Actions, Update shop, Run workflow.
                </p>
              )}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    </div>
  );
}
