import { notFound } from "next/navigation";
import { getDiscount } from "@/lib/admin-data/discounts";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { Page } from "../../_components/ui";
import { DiscountForm } from "../discount-form";

export const instant = false;

export default async function DiscountPage({ params }: PageProps<"/admin/discounts/[discountId]">) {
  await requireAdmin("discounts:write");
  const { discountId } = await params;
  const d = await getDiscount(getDb(), discountId);
  if (!d) notFound();
  return (
    <Page
      title={d.code}
      back={{ href: "/admin/discounts", label: "Discounts" }}
      subtitle={`Used ${d.redemptionCount} time${d.redemptionCount === 1 ? "" : "s"}.`}
    >
      <DiscountForm d={d} />
    </Page>
  );
}
