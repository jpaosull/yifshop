// Address matches for what the customer has typed at checkout (src/lib/address-lookup). Off unless the
// shop has set up a lookup provider: then 404.
import { handleAddressLookup } from "@/lib/address-lookup/http";

export async function POST(req: Request): Promise<Response> {
  return handleAddressLookup(req, "suggest");
}
