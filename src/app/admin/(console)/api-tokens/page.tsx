import { KeyRoundIcon } from "lucide-react";
import { headers } from "next/headers";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  apiTokenScopes,
  DEFAULT_TOKEN_DAYS,
  listApiTokens,
  MAX_TOKEN_DAYS,
  scopeInfo,
  writeScopes,
} from "@/lib/api-tokens";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { env } from "@/lib/security/env";
import { shop } from "@/shop.config";
import { ActionForm } from "../_components/action-form";
import { Badge, dateTime, IndexTable, Page, Section, StatusBadge } from "../_components/ui";
import { createApiTokenAction, revokeApiTokenAction } from "./actions";
import { CreateTokenForm, SetupInstructions } from "./token-forms";

export const instant = false;

/** The MCP endpoint as clients should call it: the shop's address in production, this host locally. */
async function mcpUrl(): Promise<string> {
  if (env.isProd()) return `${env.baseUrl()}/api/mcp`;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? "http";
  return host ? `${proto}://${host}/api/mcp` : `${env.baseUrl()}/api/mcp`;
}

export default async function ApiTokensPage() {
  // Anyone can open this to revoke their own tokens; making tokens and seeing everyone's is owner only.
  const { admin } = await requireAdmin("dashboard:view");
  const manage = can(admin.role, "api_tokens:manage");
  const [tokens, url] = await Promise.all([listApiTokens(getDb(), admin), mcpUrl()]);
  const server = shop.id;
  return (
    <Page
      title="Connect Claude"
      width="wide"
      subtitle={
        <>
          Run the shop by chatting with Claude: ask how sales are going, find orders, change stock, start a
          sale. Make a token here, then add the shop to Claude (or Claude Code, Cursor, VS Code). A token lets
          the AI tool read the shop and, if you allow it, make the changes you tick, acting as you. It can
          never do more than your role, stops working if you are disabled or no longer an owner, and every
          change it makes is in the audit log with its name. Refunds, cancellations, deleting things, staff
          and settings stay here in the admin.
        </>
      }
    >
      {!env.mcpEnabled() ? (
        <Badge tone="critical">
          MCP_ENABLED is off: every token is refused until it is switched back on.
        </Badge>
      ) : null}

      <IndexTable
        headings={["Token", "Can", "Expires and last use", "Status", ""]}
        empty={{
          title: "No tokens yet",
          description: manage
            ? "Make one below, then connect Claude with it."
            : "Only owners can make tokens.",
          icon: KeyRoundIcon,
        }}
      >
        {tokens.map((t) => {
          const writes = t.scopes.filter((s) => s !== "read");
          // Secondary details sit under each cell's main line, and the scopes wrap, so the row (and its
          // Revoke button) fits the page without scrolling sideways.
          return (
            <TableRow key={t.id} className="align-top">
              <TableCell className="whitespace-normal">
                {t.name}
                <div className="font-mono text-xs text-muted-foreground">{t.prefix}…</div>
                <div className="text-xs text-muted-foreground">
                  {t.adminUserId === admin.id ? "Yours" : t.adminName}, made {dateTime(t.createdAt)}
                </div>
              </TableCell>
              <TableCell className="whitespace-normal">
                {writes.length === 0 ? (
                  <Badge>Read-only</Badge>
                ) : (
                  <div className="flex max-w-72 flex-wrap gap-1">
                    <Badge>Read</Badge>
                    {writes.map((s) => (
                      <Badge key={s} tone="warning">
                        {scopeInfo()[s]?.label ?? s}
                      </Badge>
                    ))}
                  </div>
                )}
              </TableCell>
              <TableCell>
                Expires {dateTime(t.expiresAt)}
                <div className="text-xs text-muted-foreground">
                  {t.lastUsedAt ? `Last used ${dateTime(t.lastUsedAt)}` : "Never used"}
                  {t.lastUsedIp ? ` from ${t.lastUsedIp}` : ""}
                </div>
              </TableCell>
              <TableCell>
                <StatusBadge status={t.state} />
              </TableCell>
              <TableCell>
                {t.state === "revoked" ? null : (
                  <ActionForm
                    action={revokeApiTokenAction}
                    submit="Revoke"
                    danger
                    confirm={`Revoke "${t.name}"? Anything using it stops working at once. This can't be undone.`}
                    className="flex"
                  >
                    <input type="hidden" name="id" value={t.id} />
                  </ActionForm>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </IndexTable>

      {manage ? (
        <Section title="Make a token">
          <CreateTokenForm
            action={createApiTokenAction}
            scopes={writeScopes().map((s) => ({ value: s, ...scopeInfo()[s] }))}
            url={url}
            server={server}
            defaultDays={DEFAULT_TOKEN_DAYS}
            maxDays={MAX_TOKEN_DAYS}
          />
        </Section>
      ) : null}

      <Section title="Add the shop to your AI tool">
        <div className="flex flex-col gap-3 text-sm">
          <p>
            The shop&apos;s MCP server is at <code className="font-mono">{url}</code>. Put your token where it
            says <code className="font-mono">yfs_YOUR_TOKEN</code>. Changes always show you a preview first;
            Claude asks before it confirms them.
          </p>
          <SetupInstructions url={url} server={server} />
          <p className="text-muted-foreground">
            Scopes:{" "}
            {apiTokenScopes()
              .map((s) => `${scopeInfo()[s]?.label ?? s} (${s})`)
              .join(", ")}
            . See docs/mcp.md for the full list of tools.
          </p>
        </div>
      </Section>
    </Page>
  );
}
