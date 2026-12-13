// The admin's Photos card renders the same on the server and in the browser: its local ids (used in the alt
// text fields' ids) come from the list position, not a counter shared by every render, so hydration matches.
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PhotosEditor } from "@/app/admin/(console)/catalogue/[productId]/photos-editor";

describe("photos editor", () => {
  it("renders the same markup every time (server and browser agree)", () => {
    const props = {
      productId: "00000000-0000-4000-8000-000000000000",
      productTitle: "Mug",
      photos: [
        { src: "/a.jpg", alt: "Front" },
        { src: "/b.jpg", alt: "Back" },
      ],
      colours: [],
      canUpload: true,
      maxPhotos: 8,
    };
    const first = renderToString(createElement(PhotosEditor, props));
    const second = renderToString(createElement(PhotosEditor, props));
    expect(first).toContain("alt-p0");
    expect(second).toBe(first);
  });
});
