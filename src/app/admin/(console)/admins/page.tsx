import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { listAdmins } from "@/lib/admin-data/admins";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { ActionForm } from "../_components/action-form";
import { dateTime, IndexTable, Page, Section, StatusBadge } from "../_components/ui";
import { OptionSelect } from "../catalogue/option-select";
import {
  changeAdminRoleAction,
  inviteAdminAction,
  resetAdminTotpAction,
  setAdminStatusAction,
} from "./actions";

export const instant = false;

export default async function AdminsPage() {
  const { admin } = await requireAdmin("admins:manage");
  const admins = await listAdmins(getDb());
  return (
    <Page
      title="Admin users"
      width="wide"
      subtitle="Owner only. Inviting someone emails them a one-time sign-in link; they set up their second factor on first sign-in."
    >
      <IndexTable headings={["Admin", "Role", "Status", "Second factor", "Last sign-in", "Actions"]}>
        {admins.map((a) => {
          const self = a.id === admin.id;
          return (
            <TableRow key={a.id} className="align-top">
              <TableCell>
                {a.name}
                {self ? " (you)" : ""}
                <div className="text-xs text-muted-foreground">{a.email}</div>
              </TableCell>
              <TableCell>
                {self ? (
                  a.role
                ) : (
                  <ActionForm
                    action={changeAdminRoleAction}
                    submit="Change"
                    className="flex items-center gap-2"
                  >
                    <input type="hidden" name="id" value={a.id} />
                    <OptionSelect
                      name="role"
                      defaultValue={a.role}
                      label={`Role for ${a.name}`}
                      className="w-32"
                      options={[
                        { value: "owner", label: "owner" },
                        { value: "staff", label: "staff" },
                        { value: "support", label: "support" },
                        { value: "pharmacist", label: "pharmacist" },
                      ]}
                    />
                  </ActionForm>
                )}
              </TableCell>
              <TableCell>
                <StatusBadge status={a.status} />
              </TableCell>
              <TableCell>{a.totpEnabledAt ? "Enrolled" : "Not set up"}</TableCell>
              <TableCell>{a.lastSignInAt ? dateTime(a.lastSignInAt) : "Never"}</TableCell>
              <TableCell>
                {self ? (
                  <span className="text-xs text-muted-foreground">
                    Ask another owner to change your access.
                  </span>
                ) : (
                  <div className="grid gap-2">
                    <ActionForm
                      action={setAdminStatusAction}
                      submit={a.status === "active" ? "Disable" : "Enable"}
                      danger={a.status === "active"}
                      confirm={
                        a.status === "active"
                          ? `Disable ${a.name}? Their sessions end immediately.`
                          : undefined
                      }
                      className="flex"
                    >
                      <input type="hidden" name="id" value={a.id} />
                      <input
                        type="hidden"
                        name="status"
                        value={a.status === "active" ? "disabled" : "active"}
                      />
                    </ActionForm>
                    <ActionForm
                      action={resetAdminTotpAction}
                      submit="Reset second factor"
                      confirm={`Reset the second factor for ${a.name}? They will enrol again at next sign-in.`}
                      className="flex"
                    >
                      <input type="hidden" name="id" value={a.id} />
                    </ActionForm>
                  </div>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </IndexTable>

      <Section title="Invite an admin">
        <ActionForm action={inviteAdminAction} submit="Send invite">
          <FieldGroup className="grid gap-3 sm:grid-cols-3">
            <Field>
              <FieldLabel htmlFor="invite-email">Email</FieldLabel>
              <Input id="invite-email" name="email" type="email" required maxLength={254} />
            </Field>
            <Field>
              <FieldLabel htmlFor="invite-name">Name</FieldLabel>
              <Input id="invite-name" name="name" required maxLength={100} />
            </Field>
            <Field>
              <FieldLabel htmlFor="invite-role">Role</FieldLabel>
              <OptionSelect
                id="invite-role"
                name="role"
                defaultValue="support"
                options={[
                  { value: "support", label: "support (read, orders, exceptions)" },
                  { value: "staff", label: "staff (also catalogue, discounts, shipping)" },
                  { value: "owner", label: "owner (everything)" },
                  { value: "pharmacist", label: "pharmacist (medicine orders and questions)" },
                ]}
              />
            </Field>
          </FieldGroup>
        </ActionForm>
      </Section>
    </Page>
  );
}
