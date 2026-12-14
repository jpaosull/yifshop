"use client";
// The admin frame: a dark top bar across the page, the section sidebar on the left (a Sheet on small
// screens) and the main pane, a rounded light-grey frame that scrolls on its own. Pages render inside the
// pane, centred at 1000px; a page that wants more room uses <Page width="wide">.
import { CSPProvider } from "@base-ui/react/csp-provider";
import {
  BadgePercentIcon,
  BoxesIcon,
  CalendarClockIcon,
  CalendarDaysIcon,
  ClipboardListIcon,
  FactoryIcon,
  GiftIcon,
  GlobeIcon,
  HouseIcon,
  InboxIcon,
  KeyRoundIcon,
  type LucideIcon,
  MailIcon,
  MenuIcon,
  PackageCheckIcon,
  RepeatIcon,
  ScrollTextIcon,
  SearchCheckIcon,
  ShieldIcon,
  TagIcon,
  TriangleAlertIcon,
  TruckIcon,
  Undo2Icon,
  UsersIcon,
  WarehouseIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type * as React from "react";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AccountMenu } from "./account-menu";
import { CommandMenu } from "./command-menu";

export type AdminNavSection = { slug: string; title: string };

type NavItem = { href: string; title: string; icon: LucideIcon };

/** Icon and group per section slug. Slugs not listed here go at the end of the main group. */
const MAIN_ORDER = [
  "orders",
  "fulfilment",
  "due",
  "returns",
  "subscriptions",
  "catalogue",
  "inventory",
  "purchase-orders",
  "suppliers",
  "customers",
  "discounts",
  "newsletter",
  "exceptions",
];
const SETTINGS_ORDER = [
  "markets",
  "shipping",
  "delivery-dates",
  "gifts",
  "discoverability",
  "locations",
  "admins",
  "api-tokens",
  "audit",
];
const ICONS: Record<string, LucideIcon> = {
  orders: InboxIcon,
  catalogue: TagIcon,
  customers: UsersIcon,
  discounts: BadgePercentIcon,
  newsletter: MailIcon,
  exceptions: TriangleAlertIcon,
  fulfilment: PackageCheckIcon,
  returns: Undo2Icon,
  subscriptions: RepeatIcon,
  inventory: BoxesIcon,
  "purchase-orders": ClipboardListIcon,
  suppliers: FactoryIcon,
  locations: WarehouseIcon,
  markets: GlobeIcon,
  shipping: TruckIcon,
  gifts: GiftIcon,
  discoverability: SearchCheckIcon,
  due: CalendarDaysIcon,
  "delivery-dates": CalendarClockIcon,
  admins: ShieldIcon,
  audit: ScrollTextIcon,
  "api-tokens": KeyRoundIcon,
};

const rank = (order: string[], slug: string) => {
  const i = order.indexOf(slug);
  return i === -1 ? order.length : i;
};

function groupSections(sections: AdminNavSection[]): { main: NavItem[]; settings: NavItem[] } {
  const toItem = (s: AdminNavSection): NavItem => ({
    href: `/admin/${s.slug}`,
    title: s.title,
    icon: ICONS[s.slug] ?? TagIcon,
  });
  const main = sections
    .filter((s) => !SETTINGS_ORDER.includes(s.slug))
    .sort((a, b) => rank(MAIN_ORDER, a.slug) - rank(MAIN_ORDER, b.slug))
    .map(toItem);
  const settings = sections
    .filter((s) => SETTINGS_ORDER.includes(s.slug))
    .sort((a, b) => rank(SETTINGS_ORDER, a.slug) - rank(SETTINGS_ORDER, b.slug))
    .map(toItem);
  return { main: [{ href: "/admin", title: "Home", icon: HouseIcon }, ...main], settings };
}

function isActive(pathname: string, href: string): boolean {
  if (href === "/admin") return pathname === "/admin";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavMenu({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenu>
      {items.map((item) => {
        const active = isActive(pathname, item.href);
        return (
          <SidebarMenuItem key={item.href}>
            <SidebarMenuButton
              isActive={active}
              render={
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setOpenMobile(false)}
                />
              }
            >
              <item.icon />
              <span>{item.title}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

function MobileMenuButton() {
  const { toggleSidebar } = useSidebar();
  return (
    <button
      type="button"
      onClick={toggleSidebar}
      className="inline-flex size-8 items-center justify-center rounded-lg text-topbar-foreground hover:bg-topbar-muted md:hidden"
    >
      <MenuIcon className="size-5" aria-hidden />
      <span className="sr-only">Open navigation</span>
    </button>
  );
}

export function AdminShell({
  nonce,
  brand,
  shopName,
  admin,
  sections,
  children,
}: {
  /** The request's CSP nonce, for the few inline <style>/<script> tags Base UI renders. */
  nonce: string | undefined;
  /** The shop's mark and name, rendered on the server. */
  brand: React.ReactNode;
  shopName: string;
  admin: { email: string; role: string };
  sections: AdminNavSection[];
  children: React.ReactNode;
}) {
  const { main, settings } = groupSections(sections);
  return (
    <CSPProvider nonce={nonce}>
      <TooltipProvider>
        <Toaster>
          <SidebarProvider
            // Always open on desktop; on small screens the sidebar is a Sheet with its own state.
            open
            onOpenChange={() => {}}
            className="h-svh min-h-0 flex-col overflow-hidden bg-sidebar text-foreground [--sidebar-width:15rem]"
          >
            <header className="flex h-14 shrink-0 items-center gap-3 bg-topbar px-3 text-topbar-foreground md:px-4">
              <div className="flex min-w-0 items-center gap-2 md:w-(--sidebar-width)">
                <MobileMenuButton />
                <Link
                  href="/admin"
                  className="flex min-w-0 items-center gap-2 rounded-lg px-1 py-1 text-sm font-semibold"
                >
                  {brand}
                </Link>
              </div>
              <div className="flex flex-1 justify-center">
                <CommandMenu sections={[...main, ...settings].map(({ href, title }) => ({ href, title }))} />
              </div>
              <div className="flex items-center justify-end md:w-(--sidebar-width)">
                <AccountMenu email={admin.email} role={admin.role} shopName={shopName} />
              </div>
            </header>
            <div className="flex min-h-0 flex-1">
              <Sidebar className="top-14 h-[calc(100svh-3.5rem)] group-data-[side=left]:border-r-0">
                <SidebarContent className="py-2">
                  <nav aria-label="Admin" className="flex flex-1 flex-col">
                    <SidebarGroup>
                      <SidebarGroupContent>
                        <NavMenu items={main} />
                      </SidebarGroupContent>
                    </SidebarGroup>
                    {settings.length > 0 ? (
                      <SidebarGroup className="mt-auto">
                        <SidebarGroupLabel>Settings</SidebarGroupLabel>
                        <SidebarGroupContent>
                          <NavMenu items={settings} />
                        </SidebarGroupContent>
                      </SidebarGroup>
                    ) : null}
                  </nav>
                </SidebarContent>
              </Sidebar>
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-frame md:mr-2 md:rounded-t-2xl">
                <div className="flex-1 overflow-y-auto">
                  <div className="mx-auto w-full max-w-[1000px] px-4 py-6 text-sm md:px-6 has-data-[page-width=full]:max-w-none has-data-[page-width=wide]:max-w-[1400px]">
                    {children}
                  </div>
                </div>
              </div>
            </div>
          </SidebarProvider>
        </Toaster>
      </TooltipProvider>
    </CSPProvider>
  );
}
