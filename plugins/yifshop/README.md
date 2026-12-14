# Yifshop plugin for Claude Code

Three skills for working with [Yifshop](https://github.com/jpaosull/yifshop), an open-source template for a small online shop.

| Skill | Use it to |
| --- | --- |
| `/yifshop:start-yifshop` | Start a new shop when you don't have the repository yet: gets the code from GitHub and installs it, then tells you to open the folder so the repository's own skills take over. |
| `/yifshop:yifshop-docs` | Ask "how do I ... in Yifshop" and get an answer read from the docs (local ones inside a Yifshop repository, the GitHub ones otherwise). |
| `/yifshop:connect-shop` | Connect Claude Code to a deployed shop's MCP server with an admin API token. You run the command yourself, so the token never enters the chat. |

## Install

In Claude Code:

```
/plugin marketplace add jpaosull/yifshop
/plugin install yifshop@yifshop
```

Or from a terminal: `claude plugin marketplace add jpaosull/yifshop` and `claude plugin install yifshop@yifshop`.

## What it doesn't do

The skills for changing a shop (`new-shop`, `add-product`, `customise-shop`, `design-storefront`) are not in this plugin. They live in the repository's `.claude/skills/`, so they match the version of the shop you have and load whenever you open it in Claude Code.
