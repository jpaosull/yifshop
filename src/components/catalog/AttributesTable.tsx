"use client";
// A product's attributes as a two-column table, with the picked variant's own values (ring size, weight) in
// place of the product's (mergeAttributes). Follows the variant picker when there is one.
import { Table, TableBody, TableCell, TableHead, TableRow } from "@/components/ui/table";
import type { ProductAttribute } from "@/db/tables/catalog";
import { attributeValue, mergeAttributes } from "@/lib/catalog/knowledge";
import { useVariant } from "./VariantContext";

export function AttributesTable({ attributes }: { attributes: ProductAttribute[] }) {
  const ctx = useVariant();
  const rows = mergeAttributes(attributes, ctx?.variant?.attributes);
  if (rows.length === 0) return null;
  return (
    <Table className="text-[15px]">
      <TableBody>
        {rows.map((a) => (
          <TableRow key={a.label}>
            <TableHead scope="row" className="h-auto w-2/5 py-2 align-top font-normal text-muted-foreground">
              {a.label}
            </TableHead>
            <TableCell className="py-2 whitespace-normal">{attributeValue(a)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
