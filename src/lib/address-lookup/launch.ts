// What `pnpm launch:check` says about address lookup (scripts/launch-check.ts). Pure, so it can be tested
// with any settings.
import type { LaunchFinding } from "@/lib/restricted/launch";

export function addressLookupLaunchFindings(input: {
  /** env.addressLookupProvider(): "none", "google", "fake" or something unknown. */
  provider: string;
  hasGoogleKey: boolean;
  dailyLimit: number;
}): LaunchFinding[] {
  const out: LaunchFinding[] = [];
  switch (input.provider) {
    case "none":
      return out;
    case "fake":
      out.push({
        level: "fail",
        what: "ADDRESS_LOOKUP_PROVIDER is fake: it offers made-up addresses and is refused in production.",
        fix: "Set GOOGLE_PLACES_API_KEY (and ADDRESS_LOOKUP_PROVIDER=google, or leave it unset), or set it to none.",
      });
      return out;
    case "google":
      if (!input.hasGoogleKey) {
        out.push({
          level: "warn",
          what: "Address lookup is set to google but GOOGLE_PLACES_API_KEY is not set, so it is off.",
          fix: "Create a server key for the Places API (New) (docs/deploy.md, Address lookup), or set ADDRESS_LOOKUP_PROVIDER=none.",
        });
        return out;
      }
      if (input.dailyLimit === 0) {
        out.push({
          level: "warn",
          what: "ADDRESS_LOOKUP_DAILY_LIMIT is 0, so the address lookup never answers.",
          fix: "Raise it (default 2000 a day), or set ADDRESS_LOOKUP_PROVIDER=none.",
        });
      }
      return out;
    default:
      out.push({
        level: "warn",
        what: `ADDRESS_LOOKUP_PROVIDER is "${input.provider}", which this shop doesn't know, so address lookup is off.`,
        fix: "Set it to google (with GOOGLE_PLACES_API_KEY) or none.",
      });
      return out;
  }
}
