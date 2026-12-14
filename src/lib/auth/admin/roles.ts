// Admin roles and what each may do. Checked on the server for every admin page and action. Modules add
// their own permissions and sections (src/modules; ShopModule.admin).
import type { ModulePermissionKeys } from "@/lib/modules/extensions";
import { mergeModuleKeys } from "@/lib/modules/registry";

/**
 * owner, staff and support run the shop. pharmacist is for the pharmacy module (src/modules/pharmacy): it
 * reviews medicine orders and keeps the medicine catalogue; it reads orders and products but changes nothing
 * else (docs/medicines.md). Without that module the role holds only the read permissions below.
 */
export type AdminRole = "owner" | "staff" | "support" | "pharmacist";

const CORE_PERMISSIONS = {
  "dashboard:view": ["owner", "staff", "support", "pharmacist"],
  "catalogue:read": ["owner", "staff", "support", "pharmacist"],
  "catalogue:write": ["owner", "staff"],
  "orders:read": ["owner", "staff", "support", "pharmacist"],
  "orders:update": ["owner", "staff", "support"],
  "orders:refund": ["owner", "staff"],
  "customers:read": ["owner", "staff", "support"],
  "customers:delete": ["owner"],
  /** See the newsletter list and counts, and unsubscribe someone who asks. */
  "newsletter:read": ["owner", "staff"],
  "newsletter:manage": ["owner", "staff"],
  /** Download the list of subscribers (personal data leaving the system): owner only, audited. */
  "newsletter:export": ["owner"],
  "discounts:write": ["owner", "staff"],
  "shipping:write": ["owner", "staff"],
  "markets:write": ["owner"],
  "exceptions:resolve": ["owner", "staff", "support"],
  /** See stock levels, locations, the movement ledger, transfers and low stock. */
  "inventory:read": ["owner", "staff", "support"],
  /** Adjust, count and transfer stock; add and change locations; reorder points. */
  "inventory:manage": ["owner", "staff"],
  /** See returns (RMAs). Support also opens them and records what came back. */
  "returns:read": ["owner", "staff", "support"],
  "returns:manage": ["owner", "staff", "support"],
  /** See subscriptions (Stripe Billing) and their renewal orders. */
  "subscriptions:read": ["owner", "staff", "support"],
  /**
   * Pause, resume or cancel a customer's subscription; retry one that didn't start. Changes what is charged
   * and sent, so like inventory and purchasing it is owner and staff only; support can see them.
   */
  "subscriptions:manage": ["owner", "staff"],
  /** Suppliers and purchase orders. */
  "purchasing:read": ["owner", "staff"],
  "purchasing:manage": ["owner", "staff"],
  "admins:manage": ["owner"],
  "audit:read": ["owner"],
  /**
   * Make API tokens for the shop's MCP server (/api/mcp), see every token and revoke any. A token only works
   * while the admin who made it still has this permission; anyone may revoke their own.
   */
  "api_tokens:manage": ["owner"],
} as const satisfies Record<string, readonly AdminRole[]>;

/** Core's permissions, and each installed module's own (`"medicines:review"` with the pharmacy module). */
export type Permission = keyof typeof CORE_PERMISSIONS | keyof ModulePermissionKeys;

/** Every permission with the roles that hold it: core's and the installed modules'. */
export function permissions(): Record<string, readonly AdminRole[]> {
  return mergeModuleKeys<readonly AdminRole[]>("permission", CORE_PERMISSIONS, (m) => m.admin?.permissions);
}

export function can(role: AdminRole, permission: Permission): boolean {
  const all = permissions();
  return Object.hasOwn(all, permission) && (all[permission] ?? []).includes(role);
}

/** Admin sections shown in the nav, with the permission needed to open each. */
export const ADMIN_SECTIONS = [
  { slug: "catalogue", title: "Catalogue", permission: "catalogue:read" },
  // How search engines and AI assistants see the shop: a checklist and the public files (src/lib/discoverability).
  { slug: "discoverability", title: "Search and AI", permission: "catalogue:read" },
  { slug: "orders", title: "Orders", permission: "orders:read" },
  { slug: "customers", title: "Customers", permission: "customers:read" },
  { slug: "newsletter", title: "Newsletter", permission: "newsletter:read" },
  { slug: "discounts", title: "Discounts", permission: "discounts:write" },
  { slug: "shipping", title: "Shipping", permission: "shipping:write" },
  { slug: "delivery-dates", title: "Delivery dates", permission: "shipping:write" },
  // "This is a gift", gift wrap and gift receipts per market (src/lib/gifts).
  { slug: "gifts", title: "Gift options", permission: "shipping:write" },
  { slug: "markets", title: "Markets", permission: "markets:write" },
  { slug: "exceptions", title: "Exceptions", permission: "exceptions:resolve" },
  { slug: "fulfilment", title: "Fulfilment", permission: "orders:read" },
  // Orders by delivery or collection date, and what to make each day (src/lib/scheduling).
  { slug: "due", title: "Orders due", permission: "orders:read" },
  { slug: "returns", title: "Returns", permission: "returns:read" },
  { slug: "subscriptions", title: "Subscriptions", permission: "subscriptions:read" },
  { slug: "inventory", title: "Inventory", permission: "inventory:read" },
  { slug: "purchase-orders", title: "Purchase orders", permission: "purchasing:read" },
  { slug: "suppliers", title: "Suppliers", permission: "purchasing:read" },
  { slug: "locations", title: "Locations", permission: "inventory:manage" },
  { slug: "api-tokens", title: "Connect Claude", permission: "api_tokens:manage" },
] as const satisfies readonly { slug: string; title: string; permission: Permission }[];

export type AdminSection = { slug: string; title: string; permission: Permission };

/** Core's sections, then each installed module's (the pharmacy module's Pharmacy queue). */
export function adminSections(): AdminSection[] {
  // A module's section slug may not repeat core's (its static route would win) or another module's.
  const bySlug = mergeModuleKeys(
    "admin section",
    Object.fromEntries(ADMIN_SECTIONS.map((s) => [s.slug, s as AdminSection])),
    (m) =>
      Object.fromEntries(
        (m.admin?.sections ?? []).map((s) => [
          s.slug,
          { slug: s.slug, title: s.title, permission: s.permission as Permission },
        ]),
      ),
  );
  return Object.values(bySlug);
}
