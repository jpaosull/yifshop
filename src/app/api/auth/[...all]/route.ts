// Better Auth endpoints for customer sign-in (/api/auth/*). Better Auth checks Origin against
// trustedOrigins on state-changing requests (its CSRF protection) and applies its own rate limits.
import { getCustomerAuth } from "@/lib/auth/customer";

export async function GET(request: Request): Promise<Response> {
  return getCustomerAuth().handler(request);
}

export async function POST(request: Request): Promise<Response> {
  return getCustomerAuth().handler(request);
}
