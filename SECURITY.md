# Security

## Reporting a vulnerability

Please report it privately, not in a public issue or pull request.

Use GitHub's private reporting: the **Security** tab of this repository, then **Report a vulnerability**. (Maintainers: turn on "Private vulnerability reporting" under Settings, Code security.) If that isn't available, email the address in the repository owner's GitHub profile.

Include what you found, how to reproduce it, and what it could let someone do. We will reply within a few days, tell you when it is fixed, and credit you if you want.

Please don't test against a live shop you don't own, or access other people's data.

## What counts

Anything that lets someone read or change data they shouldn't: other customers' orders, the admin without signing in, prices or stock sent from the browser being trusted, payments or webhooks being faked, secrets leaking.

## If you run a shop from this template

You are responsible for your own deployment: keep dependencies updated, keep secrets in your host's secret store, and run `pnpm launch:check` before launch.
