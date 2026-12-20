import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, test } from "vitest";
import type {   DrawnPage } from "../../src/core";
import { drawPictures, planPicture } from "../../src/core/exports/sharedPictures";








describe("a web page to share: page pictures", { timeout: 60_000 }, () => {





  test("a contradicted quote is outlined in red on its picture, a found one washed green", async () => {
    const canvas = createCanvas(800, 1100);
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 800, 1100);
    context.fillStyle = "#000";
    context.font = "16px sans-serif";
    const lines = ["The covenant held until April.", "It was breached in May.", "Talks went on."];
    for (const [index, text] of lines.entries()) context.fillText(text, 60, 500 + index * 24);
    const page: DrawnPage = {
      data: new Uint8Array(canvas.toBuffer("image/png")),
      type: "image/png",
      width: 800,
      height: 1100,
      text: lines.map((text, index) => ({
        text,
        breakAfter: true,
        box: { x: 60, y: 486 + index * 24, width: text.length * 8, height: 18 },
      })),
    };
    const attributes = {
      quote: "It was breached in May.",
      location: { kind: "page" as const, from: 1, to: 1 },
      pageFrom: 1,
      pageTo: 1,
    };
    const outlined = planPicture(page, attributes, "contradicted", []);
    const washed = planPicture(page, attributes, "found", []);
    if (!outlined || !washed) throw new Error("No picture was planned.");

    const drawn = await drawPictures([outlined, washed]);

    const colours = async (result: (typeof drawn)[number] | undefined) => {
      if (!result || !("data" in result)) throw new Error("A picture wasn't drawn.");
      const image = await loadImage(Buffer.from(result.data));
      const surface = createCanvas(image.width, image.height);
      surface.getContext("2d").drawImage(image, 0, 0);
      const pixels = surface.getContext("2d").getImageData(0, 0, image.width, image.height).data;
      let red = 0;
      let wash = 0;
      for (let at = 0; at < pixels.length; at += 4) {
        const [r = 0, g = 0, b = 0] = [pixels[at], pixels[at + 1], pixels[at + 2]];
        if (r > 140 && g < 90 && b < 90) red++;
        if (Math.abs(r - 220) < 8 && Math.abs(g - 243) < 8 && Math.abs(b - 228) < 8) wash++;
      }
      return { red, wash };
    };
    const contradicted = await colours(drawn[0]);
    const found = await colours(drawn[1]);
    expect(contradicted.red).toBeGreaterThan(100);
    expect(contradicted.wash).toBe(0);
    expect(found.wash).toBeGreaterThan(100);
    expect(found.red).toBe(0);
  });
});
