// The full address for the match the customer picked at checkout, split into the form's fields
// (src/lib/address-lookup). Off unless the shop has set up a lookup provider: then 404.
import { handleAddressLookup } from "@/lib/address-lookup/http";

export async function POST(req: Request): Promise<Response> {
  return handleAddressLookup(req, "details");
}
