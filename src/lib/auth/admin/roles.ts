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
  /**
   * Build draft orders in the admin (phone, email or in-person orders) and email the customer a link to pay
   * for one at the normal checkout. Nothing is charged or reserved until the customer pays.
   */
  "orders:create": ["owner", "staff", "support"],
  /**
   * Finish a draft as paid: staff record a payment taken outside the shop (cash, card terminal, bank
   * transfer), and the order is made and its stock reserved at once. No payment provider vouches for the
   * money, so like refunds it is owner and staff only.
   */
  "orders:mark_paid": ["owner", "staff"],
  "customers:read": ["owner", "staff", "support"],
  /** Add a customer account in the admin (and invite them to sign in). */
  "customers:create": ["owner", "staff", "support"],
  /** Change an account's name, phone, default address and staff note (and its email until it is verified). */
  "customers:update": ["owner", "staff", "support"],
  "customers:delete": ["owner"],
  /** See the newsletter list and counts, and unsubscribe someone who asks. */
  "newsletter:read": ["owner", "staff"],
  "newsletter:manage": ["owner", "staff"],
  /** Download the list of subscribers (personal data leaving the system): owner only, audited. */
  "newsletter:export": ["owner"],
  "discounts:write": ["owner", "staff"],
  "shipping:write": ["owner", "staff"],
  "markets:write": ["owner"],
  /** Say where the business is registered for tax, and enter a rate from an accountant (src/lib/tax). */
  "tax:write": ["owner"],
  /** Shop-wide settings that belong to no other section (Settings, Orders: the customer's change window). */
  "settings:write": ["owner"],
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

/**
 * Where a section sits in the sidebar: "main" (the default) is the short list at the top, "channels" the small
 * Sales channels group, "settings" a card on the Settings page (the sidebar shows Settings as one item).
 */
export type AdminArea = "main" | "channels" | "settings";

export type AdminSection = {
  slug: string;
  title: string;
  permission: Permission;
  /** The slug of the section this one sits under; it is listed under it while you are in that section. */
  parent?: string;
  area?: AdminArea;
  /** A lucide icon name in kebab-case ("package-check"); see `ICONS` in the admin shell. */
  icon?: string;
  /** One line shown on the Settings page (settings sections). */
  description?: string;
  /**
   * Whether it is listed in the sidebar and on the Settings page right now; leave it out to always list it.
   * An unlisted section still opens by its address and is still found by the search.
   */
  listed?: () => boolean;
};

/**
 * Admin sections shown in the nav, with the permission needed to open each. The order here is the order in
 * the sidebar. This is the single source of the tree: the shell, the Settings page and the search read it.
 */
export const ADMIN_SECTIONS = [
  { slug: "orders", title: "Orders", permission: "orders:read", icon: "inbox" },
  {
    slug: "fulfilment",
    title: "Fulfilment",
    permission: "orders:read",
    parent: "orders",
    icon: "package-check",
  },
  // Orders by delivery or collection date, and what to make each day (src/lib/scheduling).
  { slug: "due", title: "Orders due", permission: "orders:read", parent: "orders", icon: "calendar-days" },
  { slug: "returns", title: "Returns", permission: "returns:read", parent: "orders", icon: "undo-2" },
  {
    slug: "subscriptions",
    title: "Subscriptions",
    permission: "subscriptions:read",
    parent: "orders",
    icon: "repeat",
  },
  {
    slug: "exceptions",
    title: "Exceptions",
    permission: "exceptions:resolve",
    parent: "orders",
    icon: "triangle-alert",
  },
  { slug: "catalogue", title: "Products", permission: "catalogue:read", icon: "tag" },
  { slug: "inventory", title: "Inventory", permission: "inventory:read", parent: "catalogue", icon: "boxes" },
  {
    slug: "purchase-orders",
    title: "Purchase orders",
    permission: "purchasing:read",
    parent: "catalogue",
    icon: "clipboard-list",
  },
  {
    slug: "suppliers",
    title: "Suppliers",
    permission: "purchasing:read",
    parent: "catalogue",
    icon: "factory",
  },
  { slug: "customers", title: "Customers", permission: "customers:read", icon: "users" },
  {
    slug: "newsletter",
    title: "Newsletter",
    permission: "newsletter:read",
    parent: "customers",
    icon: "mail",
  },
  { slug: "discounts", title: "Discounts", permission: "discounts:write", icon: "badge-percent" },
  // How search engines and AI assistants see the shop: a checklist and the public files (src/lib/discoverability).
  {
    slug: "discoverability",
    title: "Search and AI",
    permission: "catalogue:read",
    area: "channels",
    icon: "search-check",
  },
  // Tokens for the shop's MCP server, so an AI assistant such as Claude can work in the shop.
  {
    slug: "api-tokens",
    title: "AI assistants",
    permission: "api_tokens:manage",
    area: "channels",
    icon: "key-round",
  },
  {
    slug: "markets",
    title: "Markets",
    permission: "markets:write",
    area: "settings",
    icon: "globe",
    description: "Countries you sell to, and whether each is open.",
  },
  // Where the business is registered for tax and what each country is charged, in plain words (src/lib/tax).
  {
    slug: "tax",
    title: "Tax",
    permission: "tax:write",
    area: "settings",
    icon: "receipt-text",
    description: "What the shop charges in each country and why, and what you need to do.",
  },
  // The customer's change window after paying (src/lib/orders/change-window.ts).
  {
    slug: "order-settings",
    title: "Orders",
    permission: "settings:write",
    area: "settings",
    icon: "timer",
    description: "Whether customers can change or cancel an order for a while after paying.",
  },
  {
    slug: "shipping",
    title: "Shipping",
    permission: "shipping:write",
    area: "settings",
    icon: "truck",
    description: "Delivery zones, rates and free-delivery thresholds.",
  },
  {
    slug: "delivery-dates",
    title: "Delivery dates",
    permission: "shipping:write",
    area: "settings",
    icon: "calendar-clock",
    description: "Delivery and collection days, cut-off times and blocked dates.",
  },
  // Click and collect: which locations customers can collect from, and what stops it (src/lib/collection).
  {
    slug: "collection",
    title: "Click and collect",
    permission: "inventory:manage",
    area: "settings",
    icon: "store",
    description: "Let customers collect orders from one of your locations.",
  },
  {
    slug: "locations",
    title: "Locations",
    permission: "inventory:manage",
    area: "settings",
    icon: "warehouse",
    description: "Where stock is held, and collection points.",
  },
  // "This is a gift", gift wrap and gift receipts per market (src/lib/gifts).
  {
    slug: "gifts",
    title: "Gift options",
    permission: "shipping:write",
    area: "settings",
    icon: "gift",
    description: "Gift messages, gift wrap and gift receipts per market.",
  },
  {
    slug: "admins",
    title: "Staff",
    permission: "admins:manage",
    area: "settings",
    icon: "shield",
    description: "Who can sign in to the admin, and what each person may do.",
  },
  {
    slug: "audit",
    title: "Audit log",
    permission: "audit:read",
    area: "settings",
    icon: "scroll-text",
    description: "A record of every change made in the admin.",
  },
] as const satisfies readonly AdminSection[];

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
          { ...s, permission: s.permission as Permission } satisfies AdminSection,
        ]),
      ),
  );
  return Object.values(bySlug);
}

const isListed = (s: AdminSection): boolean => s.listed?.() ?? true;

export type AdminNavChild = { slug: string; title: string; href: string; icon?: string };
/** A top-level sidebar item. `href` is the section's own page, or its first openable child's. */
export type AdminNavItem = AdminNavChild & { children: AdminNavChild[]; badge?: "exceptions" };
export type AdminNav = {
  main: AdminNavItem[];
  channels: AdminNavItem[];
  /** Everything under Settings, for the Settings page, the sidebar's active state and the search. */
  settings: (AdminNavChild & { description?: string })[];
};

/**
 * The sidebar tree for one role: the sections they may open, a parent listing only the children they may
 * open. A parent whose own page they can't open links to its first child they can.
 */
export function adminNav(role: AdminRole): AdminNav {
  const all = adminSections();
  const allowed = all.filter((s) => can(role, s.permission));
  const toChild = (s: AdminSection): AdminNavChild => ({
    slug: s.slug,
    title: s.title,
    href: `/admin/${s.slug}`,
    icon: s.icon,
  });
  const top = (area: AdminArea): AdminNavItem[] => {
    const items: AdminNavItem[] = [];
    for (const parent of all.filter((s) => !s.parent && (s.area ?? "main") === area && isListed(s))) {
      const children = allowed.filter((s) => s.parent === parent.slug && isListed(s)).map(toChild);
      const own = can(role, parent.permission);
      if (!own && children.length === 0) continue;
      items.push({
        ...toChild(parent),
        href: own ? `/admin/${parent.slug}` : (children[0]?.href ?? `/admin/${parent.slug}`),
        children,
        badge: parent.slug === "orders" ? "exceptions" : undefined,
      });
    }
    return items;
  };
  return {
    main: top("main"),
    channels: top("channels"),
    settings: allowed
      .filter((s) => s.area === "settings" && isListed(s))
      .map((s) => ({ ...toChild(s), description: s.description })),
  };
}
