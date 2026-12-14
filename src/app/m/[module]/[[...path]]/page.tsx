// A module's storefront pages outside the market sections (src/modules, ShopModule.ui pages):
// /m/<module id>/<path>, e.g. /m/age-restricted, where "No" on the entry age gate leads. Outside the market
// sections, so nothing a market layout adds (the age gate) is shown over them.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { shopModules } from "@/lib/modules/registry";

// Per request, like the market sections (a module page may read the request).
export const instant = false;

async function find(params: Promise<{ module: string; path?: string[] }>) {
  const { module: id, path = [] } = await params;
  const m = shopModules().find((x) => x.id === id);
  const page = m?.ui ? (await m.ui()).pages?.[path.join("/")] : undefined;
  return page ?? null;
}

export async function generateStaticParams() {
  const out: { module: string; path: string[] }[] = [];
  for (const m of shopModules()) {
    for (const key of Object.keys((m.ui ? (await m.ui()).pages : undefined) ?? {})) {
      out.push({ module: m.id, path: key ? key.split("/") : [] });
    }
  }
  // Cache Components needs at least one; with no module pages this one is simply not found.
  return out.length > 0 ? out : [{ module: "none", path: [] }];
}

export async function generateMetadata({ params }: PageProps<"/m/[module]/[[...path]]">): Promise<Metadata> {
  return (await find(params))?.metadata ?? {};
}

export default async function ModulePage({ params }: PageProps<"/m/[module]/[[...path]]">) {
  const page = await find(params);
  if (!page) notFound();
  return <page.Page />;
}
