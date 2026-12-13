"use client";
// Opens the browser's print dialog for a pick list or packing slip.
import { PrinterIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export function PrintButton({ label = "Print" }: { label?: string }) {
  return (
    <Button type="button" onClick={() => window.print()} className="print:hidden">
      <PrinterIcon data-icon="inline-start" />
      {label}
    </Button>
  );
}
