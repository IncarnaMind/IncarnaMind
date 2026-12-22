import { expect, test } from "vitest";
import { pictureBeside } from "../../src/renderer/src/viewer/documentPicture";

test("a picture written in Markdown is one beside the file, never an address of any kind", () => {
  expect(pictureBeside("figures/a%20map.png#top")).toBe("figures/a map.png");
  for (const src of [
    "https://example.com/a.png",
    "//example.com/a.png",
    "/a.png",
    'vault:["folder","","a.png"]',
    "vault:a.png",
  ]) {
    expect(pictureBeside(src), src).toBeNull();
  }
});
