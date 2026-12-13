# Security Policy

## Reporting a vulnerability

If you find a security vulnerability in Yifshop, please report it privately. **Do not put the details in a public GitHub issue, discussion or pull request.**

Send your report through GitHub's private vulnerability reporting: open the [Report a vulnerability](https://github.com/jpaosull/yifshop/security/advisories/new) form, which is also on this repository's security advisories page. The report stays between you and the repository's maintainers. Include:

- A description of the vulnerability.
- Steps to reproduce or a proof of concept.
- The potential impact as you understand it.

If that form is not available to you, open an issue that asks the maintainers for a private way to reach them, and leave every detail of the vulnerability out of it.

The project has no email address for reports. Each shop built from Yifshop has its own support address, and that address reaches the shop, not the people who maintain this code. A problem with one particular shop, such as its settings, orders or customer data, belongs with the business that runs it.

Please don't test against a live shop you don't own, and don't access other people's data.

We will acknowledge your report within 7 days and aim to provide a fix or mitigation plan within 30 days, depending on severity and complexity.

## Scope

This policy covers the Yifshop code in this repository, including:

- Customer and staff sign-in, sessions and guest order links
- Checkout, prices, discounts, tax and stock (anything sent by the browser being trusted)
- Payment and webhook handling (Stripe and the payment provider interfaces)
- Admin permissions and the audit log
- Access to customer data: orders, addresses, accounts and data export
- Photo uploads, emails and the scheduled job routes

## Out of scope

- Vulnerabilities in third-party dependencies (report those to the upstream project, though we appreciate a heads-up)
- Issues in your own deployment's configuration (hosting, DNS, TLS, secrets, firewall)
- Social engineering attacks

## Supported versions

Security fixes are applied to the latest release only. A shop takes them through the update workflow (`docs/updating.md`).

## How the code is checked

- **Static analysis.** GitHub CodeQL (the `security-extended` queries) runs on every pull request, on `main` and weekly, over the TypeScript and over the GitHub Actions workflows. See `.github/workflows/codeql.yml`.
- **Dependencies.** Every pull request runs GitHub's dependency review, which fails on a new dependency with a known high or critical vulnerability, or under a license this project does not take (GPL, AGPL, SSPL). `pnpm audit` checks what the shop ships every week and on `main`. See `.github/workflows/dependency-audit.yml`.
- **Repository practices.** OpenSSF Scorecard scores the repository weekly; the result is at [scorecard.dev](https://scorecard.dev/viewer/?uri=github.com/jpaosull/yifshop).
- **Tests.** Typecheck, lint, the test suite against a real Postgres, and a production build run on every pull request (`.github/workflows/ci.yml`).

## Verifying a release

Each release has these files attached, made by `.github/workflows/release-artifacts.yml`:

- `yifshop-<version>.tar.gz`: the source of the tagged commit.
- `yifshop-<version>.cdx.json`: a software bill of materials in CycloneDX format, listing every package in the lockfile with its version and license.
- `SHA256SUMS`: their checksums.

Each file has a GitHub artifact attestation, signed through Sigstore, saying which workflow run in this repository made it from which commit. To check one with the GitHub CLI:

```sh
gh attestation verify yifshop-<version>.tar.gz -R jpaosull/yifshop
```

## If you run a shop from this template

You are responsible for your own deployment: take template updates, keep secrets in your host's secret store, and run `pnpm launch:check` before launch.

## Recognition

We appreciate responsible disclosure. If you report a valid vulnerability, we are happy to credit you in the fix commit or release notes unless you prefer to remain anonymous.
