// Admin roles and what each may do. Checked on the server for every admin page and action.

export type AdminRole = "owner" | "staff" | "support";

export const PERMISSIONS = {
  "dashboard:view": ["owner", "staff", "support"],
  "catalogue:read": ["owner", "staff", "support"],
  "catalogue:write": ["owner", "staff"],
  "orders:read": ["owner", "staff", "support"],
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
} as const satisfies Record<string, readonly AdminRole[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: AdminRole, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly AdminRole[]).includes(role);
}

/** Admin sections shown in the nav, with the permission needed to open each. */
export const ADMIN_SECTIONS = [
  { slug: "catalogue", title: "Catalogue", permission: "catalogue:read" },
  { slug: "orders", title: "Orders", permission: "orders:read" },
  { slug: "customers", title: "Customers", permission: "customers:read" },
  { slug: "newsletter", title: "Newsletter", permission: "newsletter:read" },
  { slug: "discounts", title: "Discounts", permission: "discounts:write" },
  { slug: "shipping", title: "Shipping", permission: "shipping:write" },
  { slug: "markets", title: "Markets", permission: "markets:write" },
  { slug: "exceptions", title: "Exceptions", permission: "exceptions:resolve" },
  { slug: "fulfilment", title: "Fulfilment", permission: "orders:read" },
  { slug: "returns", title: "Returns", permission: "returns:read" },
  { slug: "subscriptions", title: "Subscriptions", permission: "subscriptions:read" },
  { slug: "inventory", title: "Inventory", permission: "inventory:read" },
  { slug: "purchase-orders", title: "Purchase orders", permission: "purchasing:read" },
  { slug: "suppliers", title: "Suppliers", permission: "purchasing:read" },
  { slug: "locations", title: "Locations", permission: "inventory:manage" },
] as const satisfies readonly { slug: string; title: string; permission: Permission }[];
