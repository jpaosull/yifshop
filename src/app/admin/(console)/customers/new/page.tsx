import { requireAdmin } from "@/lib/auth/admin/session";
import { Page, Section } from "../../_components/ui";
import { CustomerForm } from "../customer-form";

export const instant = false;

export default async function NewCustomerPage() {
  await requireAdmin("customers:create");
  return (
    <Page
      title="Add customer"
      subtitle="For someone who orders by phone, email or in person. They can sign in later with the same email."
      back={{ href: "/admin/customers", label: "Customers" }}
    >
      <Section>
        <CustomerForm />
      </Section>
    </Page>
  );
}
