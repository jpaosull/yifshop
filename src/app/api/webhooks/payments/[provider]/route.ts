// Webhooks from a module's own payment provider (src/modules: the age-restricted module's restricted-goods
// provider). The module that owns the provider named in the path handles the request: it checks the
// signature first, then records and runs each event once.
import { getDb } from "@/lib/db";
import { modulePaymentProvider } from "@/lib/modules/payments";
import { getPaymentGateway } from "@/lib/payments";
import { env } from "@/lib/security/env";

export async function POST(request: Request, ctx: RouteContext<"/api/webhooks/payments/[provider]">) {
  const { provider: name } = await ctx.params;
  const provider = modulePaymentProvider(name);
  if (!provider) return Response.json({ error: "Not configured" }, { status: 404 });
  const gateway = env.stripeSecretKey() ? getPaymentGateway() : null;
  return provider.webhook(request, { db: getDb(), gateway });
}
