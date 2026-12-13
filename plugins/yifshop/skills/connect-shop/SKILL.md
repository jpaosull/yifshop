---
name: connect-shop
description: Connect Claude Code to a deployed Yifshop shop through the shop's MCP server, so Claude can work with its products, orders and stock. Use when the user asks to connect, link or give Claude access to their live shop, to set up the shop's MCP server, or about admin API tokens.
---

# Connect Claude to a deployed Yifshop shop

A deployed shop can offer an MCP server at `/api/mcp`. Claude Code connects to it with an admin API token, and then works with the shop's data through the same admin functions the admin screens use (roles and the audit log apply). It needs a shop version that has the MCP server; if `https://<shop>/api/mcp` answers 404 or the admin has no **API tokens** page, the shop needs updating first (see `docs/updating.md`), and the shop's own `docs/` describe the server in full if it has one.

## The one rule: the token never enters this chat

An API token is a password for the shop's admin. Never ask the user to paste it here, never read it from their files or terminal, and never put it in a command you run, a file you write or a config you commit. The user creates it and runs the connect command in their own terminal. If they paste a token anyway, tell them to revoke it in the admin and make a new one.

## Steps to give the user

1. **Create a token.** Sign in to the shop's admin (`https://<shop>/admin`), open **Connect Claude**, create one, give it a name such as "Claude Code" and the least role it needs (support for read-mostly work, staff for editing, owner only if they must). Copy it once: it is shown only once.
2. **Connect, in your own terminal** (not in this chat), with your shop's address and the token:

   ```bash
   claude mcp add --transport http yifshop https://<shop>/api/mcp --header "Authorization: Bearer <token>"
   ```

   Use the `https://` address. Leave `--scope` at its default (local to you): `--scope project` would write the token into `.mcp.json`, which gets committed.
3. **Check it.** Start Claude Code and run `/mcp`: `yifshop` should be connected. Then ask something harmless, such as "list the shop's products".

## Afterwards

- If the connection fails: `401` means the token is wrong, expired or revoked; `403` means its role is too low; `404` means the shop has no MCP server yet.
- Several shops: use a different server name for each (`yifshop-dublin`), and remove one with `claude mcp remove <name>`.
- To cut access, revoke the token under **Connect Claude** in the admin. Changes made through it are in the audit log.
- Changes made by Claude on a live shop affect real customers and orders. Ask Claude to explain a change before it makes it, and prefer a read-only token for looking around.

This plugin does not ship an MCP server entry of its own, because every shop has its own address and token.
