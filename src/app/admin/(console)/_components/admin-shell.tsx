"use client";
// The admin frame: a dark top bar across the page, the section sidebar on the left (a Sheet on small
// screens) and the main pane, a rounded light-grey frame that scrolls on its own. Pages render inside the
// pane, centred at 1000px; a page that wants more room uses <Page width="wide">.
import { CSPProvider } from "@base-ui/react/csp-provider";
import { cn } from "cn";
import {
  ExternalLinkIcon,
  HouseIcon,
  type LucideIcon,
  MenuIcon,
  SettingsIcon,
  StoreIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type * as React from "react";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AdminNav, AdminNavChild, AdminNavItem } from "@/lib/auth/admin/roles";
import { AccountMenu } from "./account-menu";
import { CommandMenu } from "./command-menu";
import { navIcon } from "./nav-icons";

/** The section a path belongs to: /admin/orders/123 is "orders"; /admin is "". */
function sectionOf(pathname: string): string {
  return pathname.split("/")[2] ?? "";
}

function NavMenu({
  items,
  activeSlug,
  counts,
}: {
  items: AdminNavItem[];
  activeSlug: string;
  counts: { exceptions: number };
}) {
  const { setOpenMobile } = useSidebar();
  const close = () => setOpenMobile(false);
  return (
    <SidebarMenu>
      {items.map((item) => {
        const own = item.slug === activeSlug;
        const inside = own || item.children.some((c) => c.slug === activeSlug);
        const Icon = navIcon(item.icon);
        const badge = item.badge === "exceptions" ? counts.exceptions : 0;
        return (
          <Collapsible key={item.slug} open={inside} render={<SidebarMenuItem />}>
            <SidebarMenuButton
              isActive={own}
              className={cn(inside && !own && "font-semibold")}
              render={<Link href={item.href} aria-current={own ? "page" : undefined} onClick={close} />}
            >
              <Icon />
              <span>{item.title}</span>
            </SidebarMenuButton>
            {badge > 0 && !inside ? <SidebarMenuBadge>{badge}</SidebarMenuBadge> : null}
            {item.children.length > 0 ? (
              <CollapsibleContent>
                <SidebarMenuSub>
                  {item.children.map((child) => (
                    <SidebarMenuSubItem key={child.slug}>
                      <SidebarMenuSubButton
                        isActive={child.slug === activeSlug}
                        render={
                          <Link
                            href={child.href}
                            aria-current={child.slug === activeSlug ? "page" : undefined}
                            onClick={close}
                          />
                        }
                      >
                        <span>{child.title}</span>
                        {child.slug === "exceptions" && counts.exceptions > 0 ? (
                          <Badge variant="critical" className="ml-auto">
                            {counts.exceptions}
                          </Badge>
                        ) : null}
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ))}
                </SidebarMenuSub>
              </CollapsibleContent>
            ) : null}
          </Collapsible>
        );
      })}
    </SidebarMenu>
  );
}

function SimpleLink({
  href,
  title,
  icon: Icon,
  active,
  external,
}: {
  href: string;
  title: string;
  icon: LucideIcon;
  active: boolean;
  external?: boolean;
}) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        render={
          <Link
            href={href}
            aria-current={active ? "page" : undefined}
            onClick={() => setOpenMobile(false)}
            {...(external ? { target: "_blank", rel: "noopener" } : {})}
          />
        }
      >
        <Icon />
        <span>{title}</span>
        {external ? <ExternalLinkIcon className="ml-auto size-3! text-muted-foreground" aria-hidden /> : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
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

/** "Settings / Markets" above a settings screen (the sidebar highlights Settings while you are on one). */
function SettingsBreadcrumb({ current }: { current: AdminNavChild }) {
  return (
    <Breadcrumb className="mb-3">
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbLink render={<Link href="/admin/settings" />}>Settings</BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator />
        <BreadcrumbItem>
          <BreadcrumbPage>{current.title}</BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export function AdminShell({
  nonce,
  brand,
  shopName,
  admin,
  nav,
  counts,
  canSeeTemplateUpdates,
  children,
}: {
  /** The request's CSP nonce, for the few inline <style>/<script> tags Base UI renders. */
  nonce: string | undefined;
  /** The shop's mark and name, rendered on the server. */
  brand: React.ReactNode;
  shopName: string;
  admin: { email: string; role: string };
  /** The tree for this admin (adminNav in src/lib/auth/admin/roles.ts). */
  nav: AdminNav;
  counts: { exceptions: number };
  canSeeTemplateUpdates: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const activeSlug = sectionOf(pathname);
  const settingsCurrent = nav.settings.find((s) => s.slug === activeSlug);
  const onSettings = activeSlug === "settings" || settingsCurrent !== undefined;
  const hasSettings = nav.settings.length > 0 || canSeeTemplateUpdates;

  // Everything the search can jump to, with the section it lives under.
  const searchable = [
    { href: "/admin", title: "Home" },
    ...nav.main.flatMap((i) => [
      { href: i.href, title: i.title },
      ...i.children.map((c) => ({ href: c.href, title: c.title, hint: i.title })),
    ]),
    ...nav.channels.map((i) => ({ href: i.href, title: i.title, hint: "Sales channels" })),
    ...(hasSettings ? [{ href: "/admin/settings", title: "Settings" }] : []),
    ...nav.settings.map((s) => ({ href: s.href, title: s.title, hint: "Settings" })),
    ...(canSeeTemplateUpdates ? [{ href: "/admin#about", title: "Template updates", hint: "Settings" }] : []),
  ];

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
                <CommandMenu sections={searchable} />
              </div>
              <div className="flex items-center justify-end md:w-(--sidebar-width)">
                <AccountMenu email={admin.email} role={admin.role} shopName={shopName} />
              </div>
            </header>
            <div className="flex min-h-0 flex-1">
              <Sidebar className="top-14 h-[calc(100svh-3.5rem)] group-data-[side=left]:border-r-0">
                <SidebarContent className="gap-0 py-2">
                  <nav aria-label="Admin" className="flex flex-1 flex-col">
                    <SidebarGroup className="py-0">
                      <SidebarGroupContent>
                        <SidebarMenu>
                          <SimpleLink
                            href="/admin"
                            title="Home"
                            icon={HouseIcon}
                            active={pathname === "/admin"}
                          />
                        </SidebarMenu>
                        <NavMenu items={nav.main} activeSlug={activeSlug} counts={counts} />
                      </SidebarGroupContent>
                    </SidebarGroup>
                    <SidebarGroup className="pb-0">
                      <SidebarGroupLabel>Sales channels</SidebarGroupLabel>
                      <SidebarGroupContent>
                        <SidebarMenu>
                          <SimpleLink
                            href="/"
                            title="Online store"
                            icon={StoreIcon}
                            active={false}
                            external
                          />
                        </SidebarMenu>
                        <NavMenu items={nav.channels} activeSlug={activeSlug} counts={counts} />
                      </SidebarGroupContent>
                    </SidebarGroup>
                  </nav>
                </SidebarContent>
                {hasSettings ? (
                  <SidebarFooter className="py-1">
                    <SidebarMenu>
                      <SimpleLink
                        href="/admin/settings"
                        title="Settings"
                        icon={SettingsIcon}
                        active={onSettings}
                      />
                    </SidebarMenu>
                  </SidebarFooter>
                ) : null}
              </Sidebar>
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-frame md:mr-2 md:rounded-t-2xl">
                <div className="flex-1 overflow-y-auto">
                  <div className="mx-auto w-full max-w-[1000px] px-4 py-6 text-sm md:px-6 has-data-[page-width=full]:max-w-none has-data-[page-width=wide]:max-w-[1400px]">
                    {settingsCurrent ? <SettingsBreadcrumb current={settingsCurrent} /> : null}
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
