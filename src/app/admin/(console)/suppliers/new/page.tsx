import { requireAdmin } from "@/lib/auth/admin/session";
import { Page, Section } from "../../_components/ui";
import { SupplierForm } from "../supplier-form";

export const instant = false;

export default async function NewSupplierPage() {
  await requireAdmin("purchasing:manage");
  return (
    <Page
      title="Add supplier"
      back={{ href: "/admin/suppliers", label: "Suppliers" }}
      subtitle="Add what they sell on the next screen."
    >
      <div className="max-w-xl">
        <Section title="Supplier details">
          <SupplierForm />
        </Section>
      </div>
    </Page>
  );
}
