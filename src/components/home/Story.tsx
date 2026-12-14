import Image from "next/image";
import { shop } from "@/shop.config";

/** A picture and a short paragraph about the shop (shop.content.story). */
export function Story() {
  const story = shop.content?.story;
  if (!story) return null;
  return (
    <section aria-labelledby="story-heading" className="grid gap-10 md:grid-cols-2 md:items-center">
      <div className="motion-safe:-rotate-2 overflow-hidden rounded-[2rem] border-4 border-foreground bg-secondary shadow-[8px_8px_0_0] shadow-primary">
        <Image
          src={story.image.src}
          alt={story.image.alt}
          width={1200}
          height={900}
          sizes="(min-width: 768px) 560px, 100vw"
          className="aspect-[4/3] w-full object-cover"
        />
      </div>
      <div className="max-w-[520px]">
        <h2 id="story-heading" className="text-[clamp(30px,4.5vw,48px)] leading-[1.05]">
          {story.heading}
        </h2>
        <p className="mt-4 text-lg leading-relaxed text-muted-foreground">{story.body}</p>
      </div>
    </section>
  );
}
