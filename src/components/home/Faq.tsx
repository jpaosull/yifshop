import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { shop } from "@/shop.config";

/** Questions and answers (shop.content.faq), one open at a time. */
export function Faq() {
  const faq = shop.content?.faq;
  if (!faq?.length) return null;
  return (
    <section aria-labelledby="faq-heading" className="mx-auto w-full max-w-[760px]">
      <h2 id="faq-heading" className="text-center text-[clamp(30px,4.5vw,48px)] leading-[1.05]">
        Questions
      </h2>
      <Accordion className="mt-8 gap-3">
        {faq.map((q) => (
          <AccordionItem
            key={q.question}
            className="rounded-2xl border-2 border-foreground bg-card px-5 not-last:border-b-2"
          >
            <AccordionTrigger className="py-4 font-display text-lg font-semibold hover:no-underline">
              {q.question}
            </AccordionTrigger>
            <AccordionContent className="pb-4 text-base text-muted-foreground">{q.answer}</AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  );
}
