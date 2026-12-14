// Which module page a catch-all route serves: a module's admin pages (/admin/<slug>/...) and its storefront
// pages (/m/<module id>/...). Looked up by own keys only, so a path such as /admin/pharmacy/constructor or
// /m/age-restricted/toString can't reach an inherited property of the pages object.
import type { ComponentType } from "react";
import { shopModules } from "./registry";
import type { ModuleUi } from "./types";

const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * The admin page for /admin/<slug>/<path>: null when no installed module has that section, "not_found" when
 * it has but not that page, else the page with the section's permission (the route checks it first; the page
 * may check a stricter one).
 */
export async function moduleAdminPage(
  slug: string,
  path: readonly string[],
): Promise<
  null | "not_found" | { permission: string; Page: ComponentType<{ param?: string }>; param?: string }
> {
  const section = shopModules()
    .flatMap((m) => m.admin?.sections ?? [])
    .find((s) => s.slug === slug);
  if (!section) return null;
  if (path.length > 1) return "not_found";
  const pages = await section.pages();
  const key = path[0] ?? "";
  const Page = own(pages, key) ?? (key ? own(pages, ":id") : undefined);
  if (!Page) return "not_found";
  return { permission: section.permission, Page, param: key || undefined };
}

type StorefrontPage = NonNullable<ModuleUi["pages"]>[string];

/** The storefront page at /m/<module id>/<path>, or null. */
export async function moduleStorefrontPage(
  id: string,
  path: readonly string[],
): Promise<StorefrontPage | null> {
  const m = shopModules().find((x) => x.id === id);
  if (!m?.ui) return null;
  return own((await m.ui()).pages, path.join("/")) ?? null;
}
