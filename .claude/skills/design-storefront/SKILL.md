---
name: design-storefront
description: Design or redesign how this Yifshop shop looks to customers: a new look and feel, a home page with sections (hero, featured products, story, values, FAQ), the header and footer, product cards and the product page, typography, spacing and imagery. Use for "redesign the home page", "make it feel more premium / playful / editorial", "add a hero with a big photo", "make it look like <mood or reference>", "design a landing page", and other storefront design work bigger than one colour or one line of text (for those, use customise-shop).
---

# Design the storefront

You are designing a real shop that takes real money, inside a template other shops share. Make it look intentional, keep it fast and accessible, and never touch how prices, stock, checkout or orders work. Presentation only.

**The design is for the storefront only, never the admin.** The admin (`/admin`) has its own fixed theme and typeface under `:root:has([data-admin])` in `globals.css` and `--font-admin-face` in `layout.tsx`. Don't edit those, don't restyle anything under `src/app/admin/`, and don't restyle the shared primitives in `src/components/ui/` (the admin uses them too): style storefront components where they are used.

Small, single changes (one colour, the font, the name, one line of text) are rows in the `customise-shop` skill. Use this skill when the request is about a look, a page or a set of sections.

## 1. Brief: settle the direction before writing code

Read what the shop sells first: `src/shop.config.ts` (name, tagline, description, markets, `home`) and the products (`src/db/seed.ts`, or `/admin/catalogue` on the running shop). Then write a short brief and show it to the user before building:

- **Mood**: three words (e.g. "warm, crafted, unhurried").
- **Palette**: values for the tokens that matter: `background`, `foreground`, `primary` / `primary-foreground`, `muted` / `muted-foreground`, `accent`, `border`, `ring`. One accent colour, used sparingly. Give contrast for text pairs (4.5:1 at least).
- **Type**: body font, and a heading font if any (both from `next/font/google`), the heading scale, weight and tracking.
- **Shape and density**: corner radius, spacing rhythm (roomy or compact), image ratio for products (square, 4:5, 3:4).
- **Home page**: the sections in order (see the section list below), with which existing text or new copy each uses.
- **One signature detail**: the thing people will remember (an oversized serif headline, a coloured band, hand-drawn underlines, a marquee of values). Just one.

If the request is vague ("make it nicer"), ask at most three questions: who buys, two or three words for the feel, and any shop or site they like the look of. If they give a reference site or screenshot, take its mood, palette and rhythm, never its logo, wording, photos or distinctive trade dress.

## 2. Where everything lives

| Part | File | Notes |
| --- | --- | --- |
| Colour tokens and radius | `:root` in `src/app/globals.css` | The storefront's theme. Change values, never names. The admin's theme is the block under `:root:has([data-admin])`: leave it alone. |
| Colours for generated images | `BRAND` in `src/app/_brand/site.ts` | Mirror `foreground`, `muted`, `muted-foreground`, `border`. Also `themeColor` in `src/app/layout.tsx`. |
| Fonts | `src/app/layout.tsx`; `--font-body` and `--font-headings` on `:root` in `globals.css` | The storefront's body font is the one with `variable: "--font-sans-face"`. A heading font: load it with `variable: "--font-display-face"`, add its `.variable` to `<html>`, and point `--font-headings` at it on `:root`. `h1`–`h3` already use it. Leave the admin's `Inter` (`--font-admin-face`) as it is. |
| Base styles | `@layer base` in `globals.css` | Heading weight and tracking, focus ring. Keep the `:focus-visible` rule and the reduced-motion block. |
| Header | `src/components/layout/SiteHeader.tsx`, `MobileMenu.tsx` | Keep the skip link, `#main` target, the market switcher and the cart count inside its `<Suspense>`. |
| Footer | `src/components/layout/SiteFooter.tsx`, `NewsletterSignup.tsx` | Links come from `footerLinks`; legal and seller details from `shop`. Keep them. |
| Logo and icons | `src/app/_brand/logo.tsx`, `mark.tsx`, `og.tsx` | See `customise-shop`. |
| Home page | `src/app/[market]/page.tsx` | A static shell; anything that reads the market or the database sits inside `<Suspense>`. New sections go in `src/components/home/`. |
| Product cards and grid | `src/components/catalog/ProductCard.tsx`, `ProductCardView.tsx`, `ProductGrid.tsx` | Prices only through `Price` / `SaleBadge` (they apply sale and was-price rules). |
| Product page | `src/components/catalog/ProductView.tsx`, `Gallery.tsx`, `ProductDetails.tsx` | Leave `AddToCartForm`, `VariantPicker` and the module slots working as they are; restyle around them. |
| Storefront cards (account, order, sign-in) | `PANEL`, `PANEL_TITLE` in `src/components/layout/panel.ts` | |
| UI primitives | `src/components/ui/` (shadcn/ui on Base UI, lucide icons) | Add a missing one with `pnpm dlx shadcn@latest add <name>`; don't restyle the primitives themselves, style where they are used. |
| Brand images (hero, story) | `public/brand/` | Product photos stay with products (`add-product` skill). |

## 3. Rules the design must keep

These come from `CLAUDE.md` and the way pages render. Breaking one breaks the shop or the template.

1. **Tokens only.** `bg-primary`, `text-muted-foreground`, `border-border`, `bg-primary/90` on hover. No raw palette classes (`bg-stone-100`), no hex in components, no inline `style` colours. A new shade means a new value for an existing token, or opacity on one (`bg-primary/10`).
2. **No shop-specific text in components.** Read `shop.name`, `shop.tagline`, `shop.description`. New copy (a hero line, a story paragraph, value points, FAQ) goes in `src/shop.config.ts`: add an optional, documented field to `ShopConfig` (e.g. `content?: { hero?: {...}; story?: {...}; values?: {...}[] }`) and a value in `shop`; the component renders nothing when the field is absent. Never invent facts about the business (awards, press, reviews, "since 1998", certifications, delivery promises): use what the user gave you, or leave a clearly marked placeholder in `shop.config.ts` and say so.
3. **No fake persuasion.** No made-up testimonials, star ratings, "12 people are looking at this", countdowns or stock warnings. Low stock and sale end times already come from real data (`lowStockShown`, the sale window).
4. **Rendering.** The home page is a static shell: database and market reads only inside `<Suspense>` with a fallback the same size as the content. Product, cart, checkout, order and account pages render per request; keep their `instant = false`. Server components by default; `"use client"` only for real interaction (a carousel's buttons, a disclosure).
5. **Content Security Policy.** Private pages run a strict nonce CSP (`src/proxy.ts`). No inline `<script>`, no third-party scripts, no fonts or CSS from other hosts (use `next/font`), no embedded iframes. Images from `public/` or the photo storage only.
6. **Images.** Use `next/image` with `width`/`height` or `fill` + `sizes`, meaningful `alt` (empty `alt=""` only for decoration), and `priority` only on the one image above the fold. Product images go through `ProductImage`.
7. **Money and prices** are never formatted by hand: `Price` and the money helpers in `src/lib/money`.
8. **Accessibility.** One `h1` per page, headings in order, text contrast 4.5:1 (3:1 for large text and UI borders), touch targets at least 44px, visible focus, nothing that only works on hover, motion only with `motion-safe:` and nothing that moves on its own.
9. **Responsive.** Design mobile first; check 375px, 768px and 1280px. Keep the content width (`max-w-[1200px] px-4 sm:px-6`) unless the design deliberately goes full bleed (then keep text inside it).
10. **No new dependencies** (animation, carousel, icon or font packages) without asking. Tailwind, `tw-animate-css`, shadcn/ui and lucide cover almost everything.
11. **In the template itself** (`shop.id` is `"yifshop"` and the user is working on Yifshop, not their own shop), keep the default look neutral and every new section optional and off unless configured. Ask before restyling the template's defaults.

## 4. Sections that work

Build the home page from these. Each is a server component in `src/components/home/`, takes its text from `shop` (or `shop.content`), and returns `null` when it has nothing to show.

| Section | What it is | Data | Notes |
| --- | --- | --- | --- |
| Hero (text) | Big headline, one line under it, one button | `shop.tagline`, `shop.description` | The current home header. Headline `text-[clamp(36px,6vw,72px)] leading-[1.02]`. |
| Hero (image) | Headline over or beside a wide photo | copy plus `public/brand/hero.jpg` | Text beside the photo on desktop and above it on phones is safest. Over a photo, add a `bg-foreground/40` scrim and check contrast. `priority` on the image. |
| Featured product | One product, big | `getShopProduct` (see `FeaturedProduct` in the home page) | Inside `<Suspense>`. A one-page shop is `home: { product }` in `shop.config.ts`. |
| Product grid | All or some products | `ProductGrid` | Inside `<Suspense fallback={<ProductGridSkeleton />}>`. `heading` and `exclude` props exist; add a `limit` or `slugs` prop to `ProductGrid` if a section needs a subset. |
| Story | Photo and a short paragraph, side by side | copy plus `public/brand/` image | `grid gap-10 md:grid-cols-2 md:items-center`; alternate sides if repeated. |
| Values | Three or four short points with lucide icons | copy | `grid gap-8 sm:grid-cols-2 lg:grid-cols-4`; icons `aria-hidden`. Only true statements (delivery, materials, returns). |
| Band | A full-width coloured strip with one line | copy | `bg-primary text-primary-foreground` or `bg-muted`. Good signature detail. |
| FAQ | Questions with answers | copy | shadcn `Accordion`. Delivery and returns answers must agree with the real settings. |
| Newsletter | Sign-up | `NewsletterSignup` | Already in the footer; repeat it on the home page only if the design calls for it. |

A section, in the house style:

```tsx
// src/components/home/Story.tsx
import Image from "next/image";
import { shop } from "@/shop.config";

/** The shop's story: a photo and a short paragraph. Nothing when shop.content.story is not set. */
export function Story() {
  const story = shop.content?.story;
  if (!story) return null;
  return (
    <section aria-labelledby="story-heading" className="grid gap-10 md:grid-cols-2 md:items-center">
      <Image
        src={story.image.src}
        alt={story.image.alt}
        width={1200}
        height={900}
        sizes="(min-width: 768px) 50vw, 100vw"
        className="aspect-[4/3] w-full rounded-2xl bg-muted object-cover"
      />
      <div className="max-w-[520px]">
        <h2 id="story-heading" className="text-[clamp(28px,4vw,44px)] leading-[1.05]">
          {story.heading}
        </h2>
        <p className="mt-4 text-lg leading-relaxed text-muted-foreground">{story.body}</p>
      </div>
    </section>
  );
}
```

## 5. Build in this order

1. **Look first.** Run `pnpm dev` and look at the home page (`/<default market>`), a product page, the cart and `/admin`, on a phone width and a desktop width. Note what to keep. Glance at `/admin` too, so you can confirm at the end that it hasn't changed.
2. **Tokens and type** (`globals.css`, `site.ts`, `layout.tsx`). Most of a new look is here. Look again before going further.
3. **Header and footer.**
4. **Home page sections**, in the order of the brief, with their copy in `shop.config.ts`.
5. **Product card, then product page.**
6. **Everything else follows the tokens**; restyle cart, checkout and account only if asked, and never change their logic.

Keep each step small enough to look at before the next.

## 6. Check it

- Look at, at 375px and 1280px: home, a product with a sale, a pre-order or coming-soon product, a product with a long name, the cart (empty and full), checkout, an order page, `/account`, a 404 (`/<market>/nope`), and `/admin`, which must look exactly as before (its own theme and font).
- A market with no products: the home page must still look finished.
- `/opengraph-image` and `/icon` (they use `BRAND`).
- Keyboard: Tab through the header, home page and product page; focus is always visible.
- No console errors, no CSP violations (the console shows them).
- `pnpm check` passes.

Then show the user screenshots of the result, say what changed, and list any placeholders in `shop.config.ts` they need to fill (copy, photos in `public/brand/`).
