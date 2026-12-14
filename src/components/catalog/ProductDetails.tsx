// The product page's details section (docs/returns-gifts-details.md): attributes, food information with the
// allergens, questions and answers, and downloads, as an accordion. The panels stay in the page while
// closed (hidden until found), so search engines, assistants and the browser's find all see them.
// The allergens are also shown in full above the buy button (FoodAllergens): EU regulation 1169/2011 asks
// for them before purchase, not behind a click.
import { DownloadIcon } from "lucide-react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FoodInfo, ProductDownload, ProductFaq } from "@/db/tables/catalog";
import type { ShopProduct } from "@/lib/catalog";
import { allergenLabel, hasDetails, NUTRITION_ROWS } from "@/lib/catalog/knowledge";
import { AttributesTable } from "./AttributesTable";

const NOTE = "rounded-2xl border-0 bg-muted p-5 text-foreground";

/** Allergens, in full, where the customer decides to buy. */
export function FoodAllergens({ food }: { food: FoodInfo }) {
  return (
    <Alert role="note" className={NOTE}>
      <AlertTitle className="text-lg font-semibold">Allergens</AlertTitle>
      <AlertDescription className="flex flex-col gap-1 text-[15px]">
        {food.contains.length > 0 ? (
          <p>
            Contains: <strong className="font-semibold">{food.contains.map(allergenLabel).join(", ")}</strong>
          </p>
        ) : (
          <p>Contains none of the 14 main allergens.</p>
        )}
        {food.mayContain.length > 0 ? (
          <p>
            May contain:{" "}
            <strong className="font-semibold">{food.mayContain.map(allergenLabel).join(", ")}</strong>
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

const fmt = (n: number) => new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(n);

function FoodPanel({ food }: { food: FoodInfo }) {
  return (
    <div className="flex flex-col gap-4 text-[15px]">
      {food.ingredients ? (
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold">Ingredients</h3>
          <p className="whitespace-pre-line">{food.ingredients}</p>
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold">Allergens</h3>
        <p>
          {food.contains.length > 0 ? (
            <>
              Contains <strong>{food.contains.map(allergenLabel).join(", ")}</strong>.{" "}
            </>
          ) : (
            "Contains none of the 14 main allergens. "
          )}
          {food.mayContain.length > 0 ? (
            <>
              May contain <strong>{food.mayContain.map(allergenLabel).join(", ")}</strong>.
            </>
          ) : null}
        </p>
      </div>
      {food.storage ? (
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold">Storage</h3>
          <p>{food.storage}</p>
        </div>
      ) : null}
      {food.shelfLife ? (
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold">Shelf life</h3>
          <p>{food.shelfLife}</p>
        </div>
      ) : null}
      {food.nutrition ? (
        <Table className="text-[15px]">
          <TableHeader>
            <TableRow>
              <TableHead>Nutrition</TableHead>
              <TableHead className="text-right">
                Per {food.nutrition.per === "100ml" ? "100 ml" : "100 g"}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {NUTRITION_ROWS.map((r) => (
              <TableRow key={r.key}>
                <TableCell className={r.label.startsWith("of which") ? "pl-6" : undefined}>
                  {r.label}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {fmt(food.nutrition?.[r.key] ?? 0)} {r.unit}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </div>
  );
}

function FaqPanel({ faqs }: { faqs: ProductFaq[] }) {
  return (
    <dl className="flex flex-col gap-4 text-[15px]">
      {faqs.map((f) => (
        <div key={f.question} className="flex flex-col gap-1">
          <dt className="font-semibold">{f.question}</dt>
          <dd className="whitespace-pre-line text-muted-foreground">{f.answer}</dd>
        </div>
      ))}
    </dl>
  );
}

function sizeText(bytes: number | undefined): string {
  if (!bytes) return "PDF";
  return bytes >= 1024 * 1024
    ? `PDF, ${fmt(bytes / 1024 / 1024)} MB`
    : `PDF, ${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function DownloadsPanel({ downloads }: { downloads: ProductDownload[] }) {
  return (
    <ul className="flex flex-col gap-2 text-[15px]">
      {downloads.map((d) => (
        <li key={d.src}>
          <a
            href={d.src}
            download
            rel="noopener"
            className="inline-flex items-center gap-2 font-medium underline underline-offset-4"
          >
            <DownloadIcon aria-hidden className="size-4" />
            {d.name}
          </a>{" "}
          <span className="text-muted-foreground">({sizeText(d.bytes)})</span>
        </li>
      ))}
    </ul>
  );
}

export function ProductDetails({
  product,
}: {
  product: Pick<ShopProduct, "attributes" | "faqs" | "food" | "downloads">;
}) {
  if (!hasDetails(product)) return null;
  const open = [product.attributes.length > 0 ? "details" : null, product.food ? "food" : null].filter(
    (v): v is string => v !== null,
  );
  return (
    <section aria-label="Product details">
      <Accordion multiple hiddenUntilFound defaultValue={open} className="border-y border-border">
        {product.attributes.length > 0 ? (
          <AccordionItem value="details">
            <AccordionTrigger className="py-4 text-base">Details</AccordionTrigger>
            <AccordionContent>
              <AttributesTable attributes={product.attributes} />
            </AccordionContent>
          </AccordionItem>
        ) : null}
        {product.food ? (
          <AccordionItem value="food">
            <AccordionTrigger className="py-4 text-base">Ingredients and allergens</AccordionTrigger>
            <AccordionContent>
              <FoodPanel food={product.food} />
            </AccordionContent>
          </AccordionItem>
        ) : null}
        {product.faqs.length > 0 ? (
          <AccordionItem value="faqs">
            <AccordionTrigger className="py-4 text-base">Questions and answers</AccordionTrigger>
            <AccordionContent>
              <FaqPanel faqs={product.faqs} />
            </AccordionContent>
          </AccordionItem>
        ) : null}
        {product.downloads.length > 0 ? (
          <AccordionItem value="downloads">
            <AccordionTrigger className="py-4 text-base">Downloads</AccordionTrigger>
            <AccordionContent>
              <DownloadsPanel downloads={product.downloads} />
            </AccordionContent>
          </AccordionItem>
        ) : null}
      </Accordion>
    </section>
  );
}
