import { serializeJsonLd } from "@/lib/discoverability/jsonld";

/**
 * A schema.org JSON-LD data block. Text is escaped by serializeJsonLd, so product or shop text can't close
 * the element. A data block is never run, so it needs no CSP nonce.
 */
export function JsonLd({ data }: { data: unknown }) {
  return (
    <script
      type="application/ld+json"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD data block, escaped by serializeJsonLd.
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
