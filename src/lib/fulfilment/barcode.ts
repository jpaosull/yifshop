// Code 128 (code set B) barcodes for printed labels, drawn as inline SVG. Self-contained: code set B covers
// printable ASCII (space to ~), which is all an order or shipment reference needs.
//
// A symbol is: quiet zone, Start B (104), one symbol per character (value = char code - 32), a checksum
// symbol ((104 + sum of value x position) mod 103, positions from 1), Stop, quiet zone. Each symbol is
// 3 bars and 3 spaces 11 modules wide; Stop is 4 bars and 3 spaces, 13 modules.

/** Bar and space widths (in modules) of symbols 0 to 106, alternating bar, space, bar, ... */
export const CODE128_PATTERNS: readonly string[] = [
  "212222",
  "222122",
  "222221",
  "121223",
  "121322",
  "131222",
  "122213",
  "122312",
  "132212",
  "221213",
  "221312",
  "231212",
  "112232",
  "122132",
  "122231",
  "113222",
  "123122",
  "123221",
  "223211",
  "221132",
  "221231",
  "213212",
  "223112",
  "312131",
  "311222",
  "321122",
  "321221",
  "312212",
  "322112",
  "322211",
  "212123",
  "212321",
  "232121",
  "111323",
  "131123",
  "131321",
  "112313",
  "132113",
  "132311",
  "211313",
  "231113",
  "231311",
  "112133",
  "112331",
  "132131",
  "113123",
  "113321",
  "133121",
  "313121",
  "211331",
  "231131",
  "213113",
  "213311",
  "213131",
  "311123",
  "311321",
  "331121",
  "312113",
  "312311",
  "332111",
  "314111",
  "221411",
  "431111",
  "111224",
  "111422",
  "121124",
  "121421",
  "141122",
  "141221",
  "112214",
  "112412",
  "122114",
  "122411",
  "142112",
  "142211",
  "241211",
  "221114",
  "413111",
  "241112",
  "134111",
  "111242",
  "121142",
  "121241",
  "114212",
  "124112",
  "124211",
  "411212",
  "421112",
  "421211",
  "212141",
  "214121",
  "412121",
  "111143",
  "111341",
  "131141",
  "114113",
  "114311",
  "411113",
  "411311",
  "113141",
  "114131",
  "311141",
  "411131",
  "211412",
  "211214",
  "211232",
  "2331112",
];

export const START_B = 104;
export const STOP = 106;
/** Blank modules either side, so a scanner finds the edges (the standard asks for at least 10). */
export const QUIET_ZONE = 10;

/** True when every character can be written in code set B. */
export function isCode128B(text: string): boolean {
  return text.length > 0 && [...text].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 126);
}

/** The symbol values of a code set B barcode: Start B, the characters, the checksum and Stop. */
export function code128BValues(text: string): number[] {
  if (!isCode128B(text)) throw new Error("Code 128B takes 1 or more printable ASCII characters");
  const data = [...text].map((c) => c.charCodeAt(0) - 32);
  const checksum = data.reduce((sum, v, i) => sum + v * (i + 1), START_B) % 103;
  return [START_B, ...data, checksum, STOP];
}

/** The barcode as modules, 1 for bar and 0 for space, without the quiet zones. */
export function code128BModules(text: string): string {
  let out = "";
  for (const v of code128BValues(text)) {
    const widths = CODE128_PATTERNS[v] ?? "";
    [...widths].forEach((w, i) => {
      out += (i % 2 === 0 ? "1" : "0").repeat(Number(w));
    });
  }
  return out;
}

/**
 * The barcode as an SVG element string, one module per user unit, stretched to the width it is given
 * (crisp edges, no anti-aliasing). Black on white; the text is left to the caller.
 */
export function code128BSvg(text: string, opts: { height?: number; label?: string } = {}): string {
  const modules = code128BModules(text);
  const height = opts.height ?? 60;
  const width = modules.length + QUIET_ZONE * 2;
  const rects: string[] = [];
  let i = 0;
  while (i < modules.length) {
    if (modules[i] === "1") {
      let j = i;
      while (modules[j] === "1") j += 1;
      rects.push(`<rect x="${i + QUIET_ZONE}" y="0" width="${j - i}" height="${height}"/>`);
      i = j;
    } else i += 1;
  }
  const label = (opts.label ?? `Barcode ${text}`).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="${label}"><rect width="${width}" height="${height}" fill="#fff"/><g fill="#000">${rects.join("")}</g></svg>`;
}
