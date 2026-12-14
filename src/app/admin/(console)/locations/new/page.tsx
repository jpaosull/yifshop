import { requireAdmin } from "@/lib/auth/admin/session";
import { Page, Section } from "../../_components/ui";
import { createLocationFormAction } from "../actions";
import { LocationForm } from "../location-form";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function NewLocationPage() {
  await requireAdmin("inventory:manage");
  return (
    <Page title="Add location" back={{ href: "/admin/locations", label: "Locations" }}>
      <Section>
        <LocationForm
          action={createLocationFormAction}
          submit="Add location"
          location={{
            name: "",
            addressLines: [],
            country: null,
            active: true,
            fulfilsOrders: true,
            sellsOnline: true,
            priority: 100,
            notes: "",
          }}
        />
      </Section>
    </Page>
  );
}
