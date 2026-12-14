// The shop's policy pages (src/components/legal/documents.tsx) as plain Markdown text, for llms-full.txt and
// the public API: the same words the pages show, from the same templates, so the two never drift apart.
//
// The pages are React elements built from a handful of components (H2, P, List, Email, links); this walks
// that tree and writes Markdown. Function components are called (awaited when async, so the returns page's
// list of non-returnable kinds, read from the database, is included); Suspense renders its children.
import { Fragment, isValidElement, type ReactNode, Suspense } from "react";
import { LEGAL_DOCS } from "@/components/legal/documents";
import { type Market, marketPath } from "@/lib/markets";
import { shop } from "@/shop.config";

type Props = { children?: ReactNode; href?: string };

async function inline(node: ReactNode): Promise<string> {
  return (await blocks(node)).join(" ").replace(/\s+/g, " ").trim();
}

/** Markdown blocks (headings, paragraphs, list items) for a React tree, in order. */
async function blocks(node: ReactNode): Promise<string[]> {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) {
    const out: string[] = [];
    for (const child of node) out.push(...(await blocks(child)));
    return mergeInline(out);
  }
  if (!isValidElement<Props>(node)) return [];
  const { type, props } = node;
  if (type === Fragment || type === Suspense) return blocks(props.children);
  if (typeof type === "function") {
    const rendered = await (type as (p: Props) => ReactNode | Promise<ReactNode>)(props);
    return blocks(rendered);
  }
  switch (type) {
    case "h2":
      return [`\n### ${await inline(props.children)}\n`];
    case "p":
      return [`\n${await inline(props.children)}\n`];
    case "ul":
      return [`\n${(await blocks(props.children)).filter((b) => b.startsWith("- ")).join("\n")}\n`];
    case "li":
      return [`- ${await inline(props.children)}`];
    case "strong":
      return [`**${await inline(props.children)}**`];
    case "a": {
      const text = await inline(props.children);
      return [props.href?.startsWith("mailto:") ? text : `[${text}](${props.href ?? ""})`];
    }
    default:
      return blocks(props.children);
  }
}

/** Adjacent inline pieces joined into one; block pieces (starting with a newline or "- ") kept apart. */
function mergeInline(parts: string[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    const isBlock = p.startsWith("\n") || p.startsWith("- ");
    const last = out.at(-1);
    if (!isBlock && last !== undefined && !last.startsWith("\n") && !last.startsWith("- "))
      out[out.length - 1] = last + p;
    else out.push(p);
  }
  return out;
}

export type PolicyText = { slug: string; title: string; description: string; path: string; markdown: string };

/**
 * Every policy page for a market as Markdown: delivery, returns, terms and privacy. Links inside are made
 * absolute with `origin`. Reads the database (the returns page's non-returnable kinds).
 */
export async function policyTexts(market: Market, origin: string): Promise<PolicyText[]> {
  const out: PolicyText[] = [];
  for (const d of LEGAL_DOCS) {
    const md = (await blocks(d.body(market)))
      .join("\n")
      .replace(/\]\(\//g, `](${origin}/`)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    out.push({
      slug: d.slug,
      title: d.title,
      description: d.description,
      path: marketPath(market.code, `/legal/${d.slug}`),
      markdown: shop.legal.reviewed ? md : `_Template wording, not yet reviewed by the shop._\n\n${md}`,
    });
  }
  return out;
}
