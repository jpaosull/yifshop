// The text of the legal pages, filled from src/shop.config.ts. These are TEMPLATES: they say what an
// ordinary small shop built on this code does, which may not be what yours does. Have them checked.
import { type ReactNode, Suspense } from "react";
import { type Market, marketPath } from "@/lib/markets";
import { env } from "@/lib/security/env";
import { shop } from "@/shop.config";
import { Email, H2, List, P } from "./LegalPage";
import { NonReturnableNote } from "./NonReturnableNote";

export type LegalDoc = {
  slug: string;
  title: string;
  description: string;
  body: (market: Market) => ReactNode;
};

const seller = () => (
  <>
    {shop.seller.legalName}, {shop.seller.address.join(", ")}
    {shop.seller.vatNumber ? `, VAT number ${shop.seller.vatNumber}` : ""}
    {shop.legal.registrationNumber ? `, company number ${shop.legal.registrationNumber}` : ""}
  </>
);

const minutes = (n: number) => `${n} minute${n === 1 ? "" : "s"}`;

const delivery: LegalDoc = {
  slug: "delivery",
  title: "Delivery",
  description: `How ${shop.name} sends your order, and how long it takes.`,
  body: (market) => (
    <>
      <H2>Where we deliver</H2>
      <P>
        In the {market.name} section of the shop we deliver to: {market.shipTo.join(", ")}. If your country
        isn't there, check the other country sections in the footer, or write to us at <Email />.
      </P>
      <H2>Cost and timing</H2>
      <P>
        The delivery price and the expected number of working days are shown at checkout, before you pay. They
        are estimates from the day we dispatch your order, not guarantees. Working days are Monday to Friday,
        excluding public holidays.
      </P>
      <H2>After you order</H2>
      <List>
        <li>We email you an order confirmation straight after payment.</li>
        <li>
          We email you again when your order is dispatched, with the carrier and a tracking number where there
          is one.
        </li>
        <li>You can follow your order from the link in those emails, or from your account.</li>
      </List>
      <H2>Pre-orders</H2>
      <P>
        An item on pre-order is sent when it is ready, around the date shown on its page. If your order has
        pre-ordered and ordinary items together, it is sent in one parcel when the pre-ordered item is ready.
        We will tell you if the date moves, and you can ask for a refund.
      </P>
      {market.code === "uk" || market.code === "us" || market.code === "eu" ? (
        <>
          <H2>Customs and import charges</H2>
          <P>
            If a parcel crosses a customs border, the carrier or customs office may charge import duty, taxes
            or a handling fee. Unless checkout says otherwise, these are not included in our prices and are
            paid by you.
          </P>
        </>
      ) : null}
      <H2>If something goes wrong</H2>
      <P>
        If your parcel is late, damaged or missing, write to <Email /> with your order number and we will sort
        it out with the carrier. Please check the parcel when it arrives and tell us about damage within a few
        days.
      </P>
    </>
  ),
};

const returns: LegalDoc = {
  slug: "returns",
  title: "Returns and refunds",
  description: `Changing your mind, faulty items and refunds at ${shop.name}.`,
  body: (market) => (
    <>
      <H2>Changing your order</H2>
      {shop.holdMinutes > 0 ? (
        <P>
          For {minutes(shop.holdMinutes)} after you pay you can fix your delivery details or cancel the order
          yourself from the order page. After that, write to <Email /> and we will help if the order hasn't
          been sent yet.
        </P>
      ) : (
        <P>
          To change or cancel an order, write to <Email /> as soon as you can. We can help if it hasn't been
          sent yet.
        </P>
      )}
      <H2>Changing your mind</H2>
      {market.code === "us" ? (
        <P>
          {shop.returnWindowDays > 0
            ? `You can return unused items in their original condition within ${shop.returnWindowDays} days of delivery for a refund.`
            : "Write to us if you want to return an item and we will tell you what we can do."}
        </P>
      ) : (
        <>
          <P>
            If you are buying as a consumer, you have the right to cancel and return your order within 14 days
            of receiving it, without giving a reason. To use it, tell us clearly (an email to <Email /> is
            fine) and send the goods back within 14 days of telling us.
          </P>
          {shop.returnWindowDays > 14 ? (
            <P>
              We give you longer than the law requires: you can ask for a return up to {shop.returnWindowDays}{" "}
              days after delivery.
            </P>
          ) : null}
        </>
      )}
      <P>
        You can ask for a return from your order page once it is delivered
        {shop.returnWindowDays > 0 ? `, for ${shop.returnWindowDays} days` : ""}, or by email. Please send
        items back unused and in their original packaging. You pay the cost of sending them back, unless the
        item was faulty or we sent the wrong thing.
      </P>
      <H2>Things we can't take back</H2>
      <P>
        Items made or personalised to your choices (for example with a name, a date or a message you entered)
        can't be returned just because you changed your mind, because they are made to your order. This
        doesn't affect your rights if they are faulty or not as described.
      </P>
      <Suspense fallback={null}>
        <NonReturnableNote />
      </Suspense>
      <H2>Faulty or wrong items</H2>
      <P>
        If an item is faulty, damaged or not as described, write to <Email /> with your order number and a
        photo. You can choose a repair, a replacement or a refund as the law allows, and we pay for the
        return. Your legal rights are not affected by anything on this page.
      </P>
      <H2>Refunds</H2>
      <P>
        We refund to the card or payment method you paid with, in {market.currency}, as soon as we receive the
        goods or proof that you have sent them back, and no later than 14 days after. A refund includes the
        standard delivery you paid for when the whole order is returned. Your bank may take a few more days to
        show it.
      </P>
    </>
  ),
};

const terms: LegalDoc = {
  slug: "terms",
  title: "Terms of sale",
  description: `The terms on which ${shop.name} sells to you.`,
  body: (market) => (
    <>
      <H2>Who we are</H2>
      <P>
        These terms are between you and <strong>{seller()}</strong> ("we", "us"), who run {shop.name}. You can
        reach us at <Email />.
      </P>
      <H2>Your order</H2>
      <P>
        Putting something in your cart isn't an offer to sell. When you place an order you offer to buy, and
        our contract starts when we send you an order confirmation by email. We may refuse or cancel an order
        (for example for a pricing mistake or a stock problem) and if we do we refund anything you paid.
      </P>
      <H2>Prices and tax</H2>
      <P>
        Prices in the {market.name} section are in {market.currency}. {market.taxNote}. Delivery is added at
        checkout and shown before you pay. Prices can change, but the price you see when you pay is the price
        you are charged.
      </P>
      <H2>Paying</H2>
      <P>
        Card payments are taken by Stripe. We never see or store your card number.
        {shop.offlinePayment.enabled
          ? ` You can also pay by ${shop.offlinePayment.label.toLowerCase()}: your order is held and sent once we receive the money.`
          : ""}
      </P>
      <H2>Discount codes and sales</H2>
      <P>
        A discount code applies to the items it is for, once per order unless it says otherwise, and can't be
        combined with other codes. Sale prices apply during the sale only.
      </P>
      <H2>Pre-orders</H2>
      <P>
        If an item is marked pre-order you pay now and we send it when it is ready, around the date shown. The
        date is our best estimate. If it changes we will tell you, and you can cancel for a refund.
      </P>
      <H2>Subscriptions</H2>
      <P>
        Where we offer "Subscribe &amp; save", your card is charged for each delivery at the interval you
        chose, at the price you agreed when you subscribed. You can skip, pause or cancel from your account at
        any time; a cancellation stops later deliveries and doesn't refund ones already paid for.
      </P>
      <H2>Delivery and returns</H2>
      <P>
        Delivery is described on our{" "}
        <a className="underline underline-offset-4" href={marketPath(market.code, "/legal/delivery")}>
          delivery page
        </a>{" "}
        and your right to cancel, return and be refunded on our{" "}
        <a className="underline underline-offset-4" href={marketPath(market.code, "/legal/returns")}>
          returns and refunds page
        </a>
        . Both are part of these terms.
      </P>
      <H2>Your legal rights</H2>
      <P>
        Nothing in these terms limits rights you have as a consumer that can't be limited by law, including
        your right to goods that match their description and are of satisfactory quality.
      </P>
      <H2>Our responsibility</H2>
      <P>
        We are responsible for losses you suffer that are a foreseeable result of our breaking these terms or
        our negligence. We are not responsible for losses that weren't foreseeable, or for delays caused by
        things outside our control. We don't limit liability for death or personal injury caused by
        negligence, for fraud, or for anything else the law doesn't allow us to limit.
      </P>
      <H2>Law</H2>
      <P>
        These terms are governed by {shop.legal.governingLaw}. If you are a consumer, you also keep the
        protection of the mandatory laws of the country where you live and may bring a claim in its courts.
      </P>
    </>
  ),
};

const privacy: LegalDoc = {
  slug: "privacy",
  title: "Privacy",
  description: `What ${shop.name} does with your personal data.`,
  body: () => (
    <>
      <H2>Who is responsible</H2>
      <P>
        <strong>{seller()}</strong> is the controller of your personal data. Questions or requests: <Email />.
      </P>
      <H2>What we collect and why</H2>
      <List>
        <li>
          <strong>Orders:</strong> your name, email, delivery and billing address, phone number if you give
          one, and what you bought. To take payment, send your order and meet our tax and accounting duties
          (contract and legal obligation).
        </li>
        <li>
          <strong>Your account:</strong> your email and how you sign in (email link, passkey, or Google or
          Apple if offered). To let you see your orders (contract).
        </li>
        <li>
          <strong>Emails about your order,</strong> such as confirmations and shipping updates (contract).
        </li>
        <li>
          <strong>Newsletter and "tell me when it's ready" sign-ups:</strong> your email and when you agreed,
          kept with a scrambled form of your IP address as proof. Only with your consent, which you can
          withdraw with the link in every email.
        </li>
        <li>
          <strong>Security and fraud prevention:</strong> your IP address and browser details in logs and rate
          limits, and a bot check on some forms (our legitimate interest in keeping the shop safe).
        </li>
      </List>
      <H2>Who we share it with</H2>
      <P>
        Only the services we need to run the shop: Stripe (card payments), our email provider (Resend), our
        hosting and database providers, carriers who deliver your parcel (name, address, phone), and
        accountants and advisers under confidentiality. We don't sell your data. Some of these providers are
        outside the EU and UK; where that happens we rely on approved safeguards such as standard contractual
        clauses.
        {env.addressLookupProvider() === "google" && env.googlePlacesApiKey() ? (
          <>
            {" "}
            If you use &ldquo;Find your address&rdquo; at checkout, what you type there is sent to Google to
            suggest matching addresses; we don&apos;t keep it. You can always type your address in instead.
          </>
        ) : null}
      </P>
      <H2>How long we keep it</H2>
      <P>
        Order and invoice records are kept for as long as tax and accounting law requires. Account and sign-up
        data is kept until you ask us to delete it or unsubscribe. Security logs are kept for a limited time.
      </P>
      <H2>Cookies</H2>
      <P>
        We use only the cookies the shop needs to work: to keep your cart, keep you signed in and protect
        forms from abuse. We don't use advertising or analytics cookies. If that changes we will say so here
        and ask first.
      </P>
      <H2>Your rights</H2>
      <P>
        You can ask us for a copy of your data, to correct or delete it, to restrict or object to how we use
        it, and to receive it in a portable form. Where we rely on consent you can withdraw it at any time.
        Write to <Email />. You can also complain to your data protection authority (in Ireland, the Data
        Protection Commission; in the UK, the Information Commissioner's Office).
      </P>
    </>
  ),
};

export const LEGAL_DOCS: readonly LegalDoc[] = [delivery, returns, terms, privacy];

export const LEGAL_SLUGS = LEGAL_DOCS.map((d) => d.slug);

export function getLegalDoc(slug: string): LegalDoc | null {
  return LEGAL_DOCS.find((d) => d.slug === slug) ?? null;
}
