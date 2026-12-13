/**
 * The logo: a rounded square with the shop's initial, beside its name. A stand-in until the shop has a logo
 * of its own: replace the drawing in LogoMark (and markImage in mark.tsx, which draws the icons) and every
 * header, footer and error page follows.
 */
import { shop } from "@/shop.config";

export const SHOP_INITIAL = shop.name.trim().charAt(0).toUpperCase();

/** The mark alone. Decorative: the name beside it carries the meaning. */
export function LogoMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" className={className}>
      <rect width="32" height="32" rx="8" fill="currentColor" />
      <text
        x="16"
        y="22.5"
        textAnchor="middle"
        fontSize="19"
        fontWeight="700"
        fontFamily="system-ui, sans-serif"
        fill="#fff"
      >
        {SHOP_INITIAL}
      </text>
    </svg>
  );
}
