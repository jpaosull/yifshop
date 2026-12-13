// A printable page inside the admin: on paper only the sheet shows. The admin shell (top bar, sidebar,
// scrolling frame) is hidden and un-clipped by a print stylesheet carrying the request's CSP nonce; the
// sheet's own controls hide themselves with Tailwind's print: variant.
import { headers } from "next/headers";

const PRINT_CSS = `@media print {
  @page { margin: 14mm; }
  html, body { background: #fff !important; height: auto !important; overflow: visible !important; }
  body * { visibility: hidden; }
  [data-print-sheet], [data-print-sheet] * { visibility: visible; }
  *:has([data-print-sheet]) { height: auto !important; max-height: none !important; overflow: visible !important; position: static !important; margin: 0 !important; padding: 0 !important; box-shadow: none !important; border-radius: 0 !important; background: none !important; }
  [data-print-sheet] { position: absolute; inset: 0 auto auto 0; width: 100%; }
}`;

export async function PrintSheet({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <div data-print-sheet className="flex flex-col gap-4 print:gap-3 print:text-xs">
      <style nonce={nonce}>{PRINT_CSS}</style>
      {children}
    </div>
  );
}
