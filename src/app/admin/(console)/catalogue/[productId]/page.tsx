import { inArray } from "drizzle-orm";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { productVariants } from "@/db";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getProductAdmin, MAX_PRODUCT_PHOTOS } from "@/lib/catalog/admin";
import { AVAILABILITIES, AVAILABILITY_LABELS, MAX_EXPECTED_LENGTH } from "@/lib/catalog/availability";
import { getCategoryTemplate } from "@/lib/catalog/knowledge-admin";
import {
  combinationKey,
  getProductOptionsAdmin,
  suggestVariantSkus,
  valueCode,
} from "@/lib/catalog/options-admin";
import { MARKET_CURRENCY, PRICE_MARKETS, saleIsOn } from "@/lib/catalog/pricing";
import { productWaitlistCounts } from "@/lib/checkout/waitlist";
import { getDb } from "@/lib/db";
import { DEFAULT_MARKET, MARKET_CODES, MARKETS } from "@/lib/markets";
import { listIngredients, productMedicineAdmin } from "@/lib/medicines/admin";
import { medicineSoldIn } from "@/lib/medicines/rules";
import { restrictedSaleCheck } from "@/lib/restricted/rules";
import { env } from "@/lib/security/env";
import { getSubscriptionSettings } from "@/lib/subscriptions/settings";
import { ActionForm } from "../../_components/action-form";
import { Badge, DescriptionList, Page, PageColumns, Section, StatusBadge } from "../../_components/ui";
import { notifyWaitlistAction, updateProductAction } from "../actions";
import { OptionSelect } from "../option-select";
import { DatesSection } from "./dates-section";
import type { Combination } from "./generate-dialog";
import {
  AttributesSection,
  DownloadsSection,
  FaqsSection,
  FoodSection,
  ReturnsSection,
} from "./knowledge-section";
import { MedicineSection } from "./medicine-section";
import { OptionsEditor } from "./options-editor";
import { PhotosEditor } from "./photos-editor";
import { RestrictionSection } from "./restriction-section";
import { SaleSection } from "./sale-section";
import { ProductLimitsSection } from "./selling-section";
import { SubscriptionSection } from "./subscription-section";
import { skuPrefixOf, type VariantRow } from "./variant-helpers";
import { VariantsEditor } from "./variants-editor";

export const instant = false;

const FIELDS_EXAMPLE = `[{ "key": "name", "label": "Name to engrave", "type": "text", "required": true, "maxLength": 20 }]`;

export default async function ProductPage({ params }: PageProps<"/admin/catalogue/[productId]">) {
  const { admin } = await requireAdmin("catalogue:read");
  const { productId } = await params;
  const data = await getProductAdmin(getDb(), productId);
  if (!data) notFound();
  const { product, variants } = data;
  const canWrite = can(admin.role, "catalogue:write");
  const waitlist = await productWaitlistCounts(getDb(), product.id);
  const canBeOrdered = product.status === "live" && product.availability !== "coming_soon";

  const waitlistCard =
    waitlist.waiting + waitlist.told > 0 || product.availability === "coming_soon" ? (
      <Section
        title="People waiting to hear"
        description={`${waitlist.waiting} waiting, ${waitlist.told} already told. Visitors sign up on the product page while it is coming soon. Each person agreed to one email and gets exactly one.`}
      >
        {canWrite && waitlist.waiting > 0 ? (
          canBeOrdered ? (
            <ActionForm
              action={notifyWaitlistAction}
              submit={`Email the ${waitlist.waiting} waiting`}
              confirm={`Email ${waitlist.waiting} ${waitlist.waiting === 1 ? "person" : "people"} that ${product.title} can now be ${product.availability === "preorder" ? "pre-ordered" : "ordered"}?`}
            >
              <input type="hidden" name="id" value={product.id} />
            </ActionForm>
          ) : (
            <p className="text-sm text-muted-foreground">
              To tell them, make the product live and set its availability to on sale or pre-order.
            </p>
          )
        ) : null}
      </Section>
    ) : null;

  const opts = await getProductOptionsAdmin(getDb(), product.id);
  if (!opts) notFound();
  const metaOf = new Map(opts.variants.map((v) => [v.id, v]));
  const rows: VariantRow[] = variants.map((v) => ({
    id: v.id,
    sku: v.sku,
    label: metaOf.get(v.id)?.label || (opts.options.length === 0 ? v.title : ""),
    active: v.active,
    stock: v.stock,
    barcode: v.barcode,
    imageSrc: v.imageSrc,
    costMinor: v.costMinor,
    costCurrency: v.costCurrency,
    weightGrams: v.weightGrams,
    values: metaOf.get(v.id)?.values ?? {},
    prices: Object.fromEntries(
      v.prices
        .filter((p) => p.currency === MARKET_CURRENCY[p.country])
        .map((p) => [
          p.country,
          {
            amountMinor: p.amountMinor,
            saleAmountMinor: p.saleAmountMinor,
            saleStartsAt: p.saleStartsAt?.toISOString() ?? null,
            saleEndsAt: p.saleEndsAt?.toISOString() ?? null,
            saleOn: saleIsOn(p, new Date()),
          },
        ]),
    ),
  }));
  /** The colour names, so an uploaded "mug-navy.jpg" can start with the alt text "Mug in Navy". */
  const colours = opts.options
    .filter((o) => /^colou?r$/i.test(o.name.trim()) || o.kind === "swatch")
    .flatMap((o) => o.values.filter((v) => !v.archived).map((v) => v.label));
  const liveOptions = opts.options.map((o) => ({ ...o, values: o.values.filter((v) => !v.archived) }));
  const valueLabel = new Map(opts.options.flatMap((o) => o.values.map((v) => [v.id, v.label] as const)));
  // Suggested SKUs: in the style the variants already follow (TEE-S-NAVY), else slug and value codes.
  const suggested = await suggestVariantSkus(getDb(), product.id, opts.missingCombinations);
  const prefix = skuPrefixOf(
    opts.variants.map((v) => ({
      sku: v.sku,
      labels: opts.options.map((o) => valueLabel.get(v.values[o.id] ?? "") ?? ""),
    })),
    valueCode,
  );
  if (prefix) {
    const styled = new Map(
      opts.missingCombinations.map((c) => [
        combinationKey(c),
        `${prefix}${c.map((id) => valueCode(valueLabel.get(id) ?? "")).join("-")}`.slice(0, 64),
      ]),
    );
    const taken = styled.size
      ? new Set(
          (
            await getDb()
              .select({ sku: productVariants.sku })
              .from(productVariants)
              .where(inArray(productVariants.sku, [...styled.values()]))
          ).map((r) => r.sku),
        )
      : new Set<string>();
    if (new Set(styled.values()).size === styled.size && ![...styled.values()].some((s) => taken.has(s))) {
      for (const [k, sku] of styled) suggested[k] = sku;
    }
  }
  const missing: Combination[] = opts.missingCombinations.map((c) => {
    const key = combinationKey(c);
    return {
      key,
      valueIds: c,
      label: c.map((id) => valueLabel.get(id) ?? "").join(" / "),
      sku: suggested[key] ?? "",
    };
  });

  const optionsCard = (
    <Section
      title="Options"
      description={
        opts.options.length > 0
          ? "What customers choose between. Drag to reorder: the shop shows options and values in this order."
          : undefined
      }
    >
      <OptionsEditor
        productId={product.id}
        options={opts.options}
        limits={opts.limits}
        variantCount={variants.length}
        photos={product.photos}
        canWrite={canWrite}
        singleVariantSku={variants.length === 1 ? (variants[0]?.sku ?? null) : null}
      />
    </Section>
  );

  const variantsCard = (
    <Section
      title="Variants"
      description="What is actually bought: SKU, price per market and stock. Click a price or SKU to change it; open a variant for everything else."
      flush
    >
      <VariantsEditor
        productId={product.id}
        variants={rows}
        options={liveOptions}
        defaultVariantId={opts.defaultVariantId}
        markets={PRICE_MARKETS.map((m) => ({
          country: m.country,
          currency: m.currency,
          name: m.name,
          locale: m.locale,
        }))}
        missing={missing}
        canWrite={canWrite}
        maxVariants={opts.limits.maxVariantsPerProduct}
        costCurrency={
          variants.find((v) => v.costCurrency)?.costCurrency ?? PRICE_MARKETS[0]?.currency ?? "EUR"
        }
      />
    </Section>
  );

  const saleCard =
    canWrite && variants.length > 0 ? <SaleSection productId={product.id} variants={variants} /> : null;
  const subscriptionCard = (
    <SubscriptionSection
      productId={product.id}
      settings={await getSubscriptionSettings(getDb(), product.id)}
      canWrite={canWrite}
    />
  );
  const restrictionCard = (
    <RestrictionSection
      productId={product.id}
      restricted={product.restricted}
      minAge={product.minAge}
      variants={variants.map((v) => ({ id: v.id, sku: v.sku, volumeMl: v.volumeMl, abvBp: v.abvBp }))}
      sellsIn={MARKET_CODES.map((code) => MARKETS[code]).flatMap((m) => {
        const c = restrictedSaleCheck(m, product);
        return c.ok ? [`${m.name} (${c.minimumAge ?? "any age"})`] : [];
      })}
      canWrite={canWrite}
    />
  );
  // Medicine details (docs/medicines.md): wide (the questions builder), so in the main column.
  const [medicine, ingredientList] = await Promise.all([
    productMedicineAdmin(getDb(), product.id),
    listIngredients(getDb()),
  ]);
  const medicineCard = medicine ? (
    <MedicineSection
      productId={product.id}
      medicine={medicine}
      ingredientChoices={ingredientList.map((i) => ({ id: i.id, name: i.name }))}
      sellsIn={
        medicine.category
          ? MARKET_CODES.filter((code) => medicineSoldIn(code, medicine.category!)).map(
              (code) => MARKETS[code].name,
            )
          : []
      }
      canWrite={can(admin.role, "medicines:manage")}
    />
  ) : null;
  const aside = (
    <div className="flex flex-col gap-4">
      {waitlistCard}
      {saleCard}
      {subscriptionCard}
      <ProductLimitsSection
        productId={product.id}
        limits={{
          maxPerOrder: product.maxPerOrder,
          maxPerCustomer: product.maxPerCustomer,
          maxPerCustomerDays: product.maxPerCustomerDays,
        }}
        canWrite={canWrite}
      />
      <DatesSection
        productId={product.id}
        noticeDays={product.noticeDays}
        dailyLimit={product.dailyLimit}
        canWrite={canWrite}
      />
      <ReturnsSection
        productId={product.id}
        returnRule={product.returnRule}
        returnNote={product.returnNote}
        giftWrap={product.giftWrap}
        hasFields={product.fields.length > 0}
        canWrite={canWrite}
      />
      {restrictionCard}
    </div>
  );
  const suggestedAttributes = await getCategoryTemplate(getDb(), product.category);
  const canUpload = env.mediaDriver() !== "none";
  const onSaleNow = variants.some((v) => v.prices.some((p) => saleIsOn(p, new Date())));

  return (
    <Page
      title={product.title}
      back={{ href: "/admin/catalogue", label: "Products" }}
      subtitle={product.slug}
      badges={
        <>
          <StatusBadge status={product.status} />
          {onSaleNow ? <Badge tone="success">Sale</Badge> : null}
          {product.availability === "available" ? null : (
            <Badge tone="info">{AVAILABILITY_LABELS[product.availability]}</Badge>
          )}
        </>
      }
      secondaryActions={
        product.status === "live" ? (
          <Button
            variant="outline"
            nativeButton={false}
            render={<a href={`/${DEFAULT_MARKET}/p/${product.slug}`} />}
          >
            View in shop
          </Button>
        ) : null
      }
    >
      {canWrite ? (
        <ActionForm action={updateProductAction} submit="Save product" className="flex flex-col gap-4">
          <input type="hidden" name="id" value={product.id} />
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-4">
              <Section title="Product">
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="title">Title</FieldLabel>
                    <Input id="title" name="title" defaultValue={product.title} required maxLength={200} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="summary">Summary</FieldLabel>
                    <Input id="summary" name="summary" defaultValue={product.summary} maxLength={200} />
                    <FieldDescription>One line under the title.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="description">Description</FieldLabel>
                    <Textarea
                      id="description"
                      name="description"
                      defaultValue={product.description}
                      rows={6}
                      maxLength={5000}
                    />
                    <FieldDescription>Plain text. A blank line starts a new paragraph.</FieldDescription>
                  </Field>
                </FieldGroup>
              </Section>
              <Section
                title="Photos"
                description="The first photo is the main one: it shows in lists and first on the product page."
              >
                <PhotosEditor
                  productId={product.id}
                  productTitle={product.title}
                  photos={product.photos}
                  colours={colours}
                  canUpload={env.mediaDriver() !== "none"}
                  maxPhotos={MAX_PRODUCT_PHOTOS}
                />
              </Section>
              <Section title="Customer fields">
                <Field>
                  <FieldLabel htmlFor="fields">Fields the customer fills in (JSON)</FieldLabel>
                  <Textarea
                    id="fields"
                    name="fields"
                    defaultValue={JSON.stringify(product.fields, null, 2)}
                    rows={5}
                    spellCheck={false}
                    className="font-mono text-xs"
                  />
                  <FieldDescription>
                    {`Leave as [] for a plain product. type is text, textarea, date or select (select needs "options"). Example: ${FIELDS_EXAMPLE}`}
                  </FieldDescription>
                </Field>
              </Section>
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              <Section title="Status">
                <Field>
                  <FieldLabel htmlFor="status">Status</FieldLabel>
                  <OptionSelect
                    id="status"
                    name="status"
                    defaultValue={product.status}
                    options={[
                      { value: "draft", label: "Draft" },
                      { value: "live", label: "Live" },
                    ]}
                  />
                  <FieldDescription>
                    Live products with a priced, active variant show in the shop. Coming soon needs neither.
                  </FieldDescription>
                </Field>
              </Section>
              <Section title="Availability">
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="availability">Availability</FieldLabel>
                    <OptionSelect
                      id="availability"
                      name="availability"
                      defaultValue={product.availability}
                      options={AVAILABILITIES.map((a) => ({ value: a, label: AVAILABILITY_LABELS[a] }))}
                    />
                    <FieldDescription>
                      Pre-order: bought and paid for now, sent when ready. Coming soon: shown but not for
                      sale, with a sign-up to be told.
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="expected">Expected</FieldLabel>
                    <Input
                      id="expected"
                      name="expected"
                      defaultValue={product.expected ?? ""}
                      maxLength={MAX_EXPECTED_LENGTH}
                      placeholder="March 2027"
                    />
                    <FieldDescription>
                      {`For pre-order and coming soon. Read after "Expected", e.g. "March 2027" or "in spring". Leave empty to promise no date.`}
                    </FieldDescription>
                  </Field>
                </FieldGroup>
              </Section>
              <Section title="Organisation">
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="category">Category</FieldLabel>
                    <Input
                      id="category"
                      name="category"
                      defaultValue={product.category}
                      required
                      maxLength={60}
                    />
                    <FieldDescription>Your own grouping. It also picks the tax rate.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="sortOrder">Order in the shop</FieldLabel>
                    <Input
                      id="sortOrder"
                      name="sortOrder"
                      type="number"
                      min={0}
                      max={9999}
                      defaultValue={product.sortOrder}
                    />
                    <FieldDescription>Lowest first.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="searchText">Search text</FieldLabel>
                    <Textarea
                      id="searchText"
                      name="searchText"
                      defaultValue={product.searchText}
                      rows={2}
                      maxLength={1000}
                    />
                    <FieldDescription>
                      Extra words people might search for, beyond the title and description.
                    </FieldDescription>
                  </Field>
                </FieldGroup>
              </Section>
            </div>
          </div>
        </ActionForm>
      ) : (
        <Section title="Details">
          <DescriptionList
            items={[
              {
                term: "Availability",
                description: `${AVAILABILITY_LABELS[product.availability]}${
                  product.availability !== "available" && product.expected
                    ? `, expected ${product.expected}`
                    : ""
                }`,
              },
              { term: "Category", description: product.category },
              { term: "Summary", description: product.summary || "None" },
              {
                term: "Description",
                description: <span className="whitespace-pre-line">{product.description || "None"}</span>,
              },
              { term: "Photos", description: product.photos.length },
              {
                term: "Fields the customer fills in",
                description: product.fields.map((f) => f.label).join(", ") || "None",
              },
            ]}
          />
        </Section>
      )}

      <PageColumns aside={aside}>
        {optionsCard}
        {variantsCard}
        {medicineCard}
        <AttributesSection
          productId={product.id}
          attributes={product.attributes}
          suggested={suggestedAttributes}
          category={product.category}
          canWrite={canWrite}
        />
        <FoodSection productId={product.id} food={product.food} canWrite={canWrite} />
        <FaqsSection productId={product.id} faqs={product.faqs} canWrite={canWrite} />
        <DownloadsSection
          productId={product.id}
          downloads={product.downloads}
          canUpload={canUpload}
          canWrite={canWrite}
        />
      </PageColumns>
    </Page>
  );
}
