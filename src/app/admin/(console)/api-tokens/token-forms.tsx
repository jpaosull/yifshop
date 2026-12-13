"use client";
// The "new token" form (shows the token once, with copy buttons) and the setup instructions for each MCP
// client. Everything else on the screen is server-rendered.
import { CheckIcon, CopyIcon } from "lucide-react";
import { useActionState, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ActionState } from "@/lib/security/validation";
import { cn } from "@/lib/utils";

type ScopeOption = { value: string; label: string; description: string };

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  return {
    copied,
    copy: async (key: string, text: string) => {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 2000);
    },
  };
}

function CodeBlock({ id, text }: { id: string; text: string }) {
  const { copied, copy } = useCopy();
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg border bg-muted p-3 pr-12 text-xs leading-relaxed text-foreground">
        <code>{text}</code>
      </pre>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="absolute top-2 right-2"
        aria-label="Copy"
        onClick={() => copy(id, text)}
      >
        {copied === id ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </div>
  );
}

const TOKEN_PLACEHOLDER = "yfs_YOUR_TOKEN";

/** How to connect each client, with the shop's URL and (right after making one) the token filled in. */
export function SetupInstructions({ url, token, server }: { url: string; token?: string; server: string }) {
  const t = token ?? TOKEN_PLACEHOLDER;
  const header = `Authorization: Bearer ${t}`;
  const claudeCode = `claude mcp add --transport http ${server} ${url} --header "${header}"`;
  const json = JSON.stringify(
    { mcpServers: { [server]: { type: "http", url, headers: { Authorization: `Bearer ${t}` } } } },
    null,
    2,
  );
  const cursor = JSON.stringify(
    { mcpServers: { [server]: { url, headers: { Authorization: `Bearer ${t}` } } } },
    null,
    2,
  );
  const inputId = `${server}-token`;
  const vscode = JSON.stringify(
    {
      inputs: [{ type: "promptString", id: inputId, description: "Shop API token", password: true }],
      servers: { [server]: { type: "http", url, headers: { Authorization: `Bearer \${input:${inputId}}` } } },
    },
    null,
    2,
  );
  return (
    <Tabs defaultValue="claude">
      <TabsList>
        <TabsTrigger value="claude">Claude (web and desktop)</TabsTrigger>
        <TabsTrigger value="code">Claude Code</TabsTrigger>
        <TabsTrigger value="cursor">Cursor</TabsTrigger>
        <TabsTrigger value="vscode">VS Code</TabsTrigger>
        <TabsTrigger value="json">Other MCP clients</TabsTrigger>
      </TabsList>
      <TabsContent value="claude" className="flex flex-col gap-3 pt-2 text-sm">
        <ol className="flex list-decimal flex-col gap-2 pl-5">
          <li>
            In Claude, open <strong>Customize &gt; Connectors</strong> (on Team and Enterprise plans an Owner
            uses <strong>Organization settings &gt; Connectors</strong>) and choose{" "}
            <strong>Add custom connector</strong>.
          </li>
          <li>
            Name it, and enter this URL:
            <CodeBlock id="url" text={url} />
          </li>
          <li>
            Choose <strong>API key</strong> and send it as <strong>Authorization: Bearer</strong> with the
            token alone, or choose <strong>No sign-in</strong> and add a request header named{" "}
            <code>authorization</code> with this value:
            <CodeBlock id="header" text={`Bearer ${t}`} />
          </li>
          <li>
            Click <strong>Add</strong>. The desktop app uses the same connectors as claude.ai once you are
            signed in.
          </li>
        </ol>
        <p className="text-muted-foreground">
          Claude connects from Anthropic&apos;s servers, so this only works once the shop is on the internet
          (not on localhost). On a Team or Enterprise plan everyone in the organization shares the token: give
          it only the scopes they all should have.
        </p>
      </TabsContent>
      <TabsContent value="code" className="flex flex-col gap-3 pt-2 text-sm">
        <p>Run this in a terminal (add --scope user to use it in every project):</p>
        <CodeBlock id="code" text={claudeCode} />
      </TabsContent>
      <TabsContent value="cursor" className="flex flex-col gap-3 pt-2 text-sm">
        <p>
          Add this to <code>~/.cursor/mcp.json</code> (your own settings, so the token stays out of any
          project), then turn the server on under <strong>Settings &gt; Tools &amp; MCP</strong>:
        </p>
        <CodeBlock id="cursor" text={cursor} />
      </TabsContent>
      <TabsContent value="vscode" className="flex flex-col gap-3 pt-2 text-sm">
        <p>
          Add this to <code>.vscode/mcp.json</code>. VS Code asks for the token when it first connects and
          keeps it, so the token isn&apos;t written in the file:
        </p>
        <CodeBlock id="vscode" text={vscode} />
      </TabsContent>
      <TabsContent value="json" className="flex flex-col gap-3 pt-2 text-sm">
        <p>
          Most clients that speak MCP over Streamable HTTP take a config like this (the key names vary a
          little between clients):
        </p>
        <CodeBlock id="json" text={json} />
      </TabsContent>
    </Tabs>
  );
}

export function CreateTokenForm({
  action,
  scopes,
  url,
  server,
  defaultDays,
  maxDays,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  scopes: ScopeOption[];
  url: string;
  server: string;
  defaultDays: number;
  maxDays: number;
}) {
  const [state, formAction, pending] = useActionState(action, { ok: true } as ActionState);
  const { copied, copy } = useCopy();
  const token = state.ok ? state.data?.token : undefined;
  const fieldErrors = Object.entries(state.fieldErrors ?? {}).filter(([, v]) => v?.length);

  return (
    <div className="flex flex-col gap-4">
      <form action={formAction} className="flex flex-col gap-4">
        <FieldGroup className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <Field>
            <FieldLabel htmlFor="token-name">Name</FieldLabel>
            <Input id="token-name" name="name" required maxLength={60} placeholder="Claude desktop" />
            <FieldDescription>Shown in the audit log beside every change it makes.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="token-days">Expires after (days)</FieldLabel>
            <Input
              id="token-days"
              name="expiresInDays"
              inputMode="numeric"
              defaultValue={String(defaultDays)}
              required
            />
            <FieldDescription>At most {maxDays}.</FieldDescription>
          </Field>
        </FieldGroup>
        <FieldSet>
          <FieldLegend variant="label">What it may change</FieldLegend>
          <FieldDescription>
            It can always read what your role can read. Leave everything unticked for a read-only token.
          </FieldDescription>
          <FieldGroup className="gap-3">
            {scopes.map((s) => (
              <Field key={s.value} orientation="horizontal">
                {/* Base UI's focusable checkbox isn't the element `htmlFor` names (that is its hidden input),
                    so it is named and described by id. */}
                <Checkbox
                  id={`scope-${s.value}`}
                  name="scopes"
                  value={s.value}
                  aria-labelledby={`scope-${s.value}-label`}
                  aria-describedby={`scope-${s.value}-description`}
                />
                <FieldContent>
                  <FieldLabel id={`scope-${s.value}-label`} htmlFor={`scope-${s.value}`}>
                    {s.label}
                  </FieldLabel>
                  <FieldDescription id={`scope-${s.value}-description`}>{s.description}</FieldDescription>
                </FieldContent>
              </Field>
            ))}
          </FieldGroup>
        </FieldSet>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending ? "Working…" : "Make token"}
          </Button>
          {state.message && !token ? (
            <p
              role={state.ok ? "status" : "alert"}
              className={cn("text-sm", state.ok ? "text-muted-foreground" : "text-destructive")}
            >
              {state.message}
            </p>
          ) : null}
        </div>
        {fieldErrors.length > 0 ? (
          <ul role="alert" className="flex flex-col gap-0.5 text-sm text-destructive">
            {fieldErrors.map(([field, errs]) => (
              <li key={field}>
                {field}: {errs?.join(", ")}
              </li>
            ))}
          </ul>
        ) : null}
      </form>

      {token ? (
        <Alert>
          <AlertTitle>{state.message}</AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <InputGroup>
              <InputGroupInput
                readOnly
                value={token}
                aria-label="New API token"
                className="font-mono text-xs"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton aria-label="Copy token" onClick={() => copy("token", token)}>
                  {copied === "token" ? <CheckIcon /> : <CopyIcon />}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            <p>
              Anyone with this token can act on the shop as you, within its scopes. Keep it like a password.
            </p>
            <SetupInstructions url={url} token={token} server={server} />
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
