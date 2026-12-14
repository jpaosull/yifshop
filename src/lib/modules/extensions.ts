// Typed extension points. Each interface here is empty in core: a module adds its own fields by declaring
// the same interface again (TypeScript merges them), in a file of its own, e.g.
//
//   declare module "@/lib/modules/extensions" {
//     interface QuoteLineExtensions { restricted?: RestrictedCategory | null }
//   }
//
// Core never reads these fields: it carries them (a quote line keeps them, a snapshot stores them) and hands
// them to the module's hooks, which do. Delete the module and its fields go with it; core still compiles.
// Every field a module adds must be optional, since core builds these objects without knowing them.

/** Fields a module keeps on each quote line (and so in the checkout snapshot and the order's lines). */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules (declaration merging)
export interface QuoteLineExtensions {}

/** Top-level fields a module keeps in the checkout snapshot (payments.quote), e.g. a date of birth. */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface CheckoutSnapshotExtensions {}

/** What a module reads from the checkout form, passed on to prepareCheckout and startPayment. */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface CheckoutArgsExtensions {}

/**
 * Things a module lets callers replace, mostly for tests: a provider, a fake. Accepted wherever core takes
 * its own deps (checkout, order creation, refunds, jobs) and passed on to the module's hooks untouched.
 */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface ModuleDeps {}

/** Extra results of pricing a cart (what a module found that the checkout needs later). */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface PricedCartExtensions {}

/** A module's own product columns, as read with the product (see ShopModule.productColumns). */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface ProductExtensions {}

/** A module's own variant columns (see ShopModule.variantColumns). */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface VariantExtensions {}

/**
 * Error codes a module's checkout can answer with: "fields" for a step whose answer is per form field
 * (`age: "fields"`, with fieldErrors), "refusal" for a plain refusal (`restricted_payment: "refusal"`).
 */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface CheckoutErrorCodes {}

/** Counts a module's erasure reports, as keys (`birthDates: true`). */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface ErasureCountKeys {}

/** A module's admin permissions, as keys (`"medicines:review": true`). Roles come from the module. */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface ModulePermissionKeys {}

/** Facts a module adds to a product's public view (JSON for agents, the shopping MCP server). */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface PublicProductFacts {}

/** A module's API token scopes, as keys (`"medicines:write": true`). */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface ModuleApiScopeKeys {}

/** A module's order check kinds, as keys (`age: true`). */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules
export interface OrderCheckKinds {}
