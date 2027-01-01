/**
 * Pictures in opened files: a picture file's zoom and its full-size viewer, a picture on a deck
 * that can't be edited, and one on a slide that can only be shown as its words (#332).
 */
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { gradientPng } from "../tests/helpers/png";
import { para, pptxOf, rel, sp, txBody, xfrm } from "../tests/helpers/pptx";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stubClipboard,
} from "./app";

const SCANS = join(__dirname, "../tests/fixtures/scans");
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006";

const picture = (id: number, alt: string) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Quay" descr="${alt}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rQuay"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(457200, 1500000, 1828800, 1828800)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
const words = (text: string) =>
  sp({
    id: 2,
    name: "Title",
    spPr: xfrm(457200, 300000, 8000000, 700000),
    body: txBody(para([`<a:r><a:rPr lang="en-GB" sz="2000"/><a:t>${text}</a:t></a:r>`])),
  });

/** Marked as final, so no slide of it is edited; the second slide's layout has no master, so it can't be drawn. */
const FINAL_DECK = pptxOf({
  slides: [
    {
      shapes: words("The quays") + picture(7, "The east quay"),
      rels: rel("rQuay", "image", "../media/quay.png"),
    },
    {
      shapes: words("The west side") + picture(8, "The west quay"),
      rels:
        rel("rQuay", "image", "../media/quay.png") +
        rel("rLayout", "slideLayout", "../slideLayouts/slideLayout2.xml"),
    },
  ],
  parts: [
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/relationships/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="${OFFICE}/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>`,
    },
    {
      name: "docProps/custom.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="${OFFICE}/custom-properties" xmlns:vt="${OFFICE}/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="_MarkAsFinal"><vt:bool>true</vt:bool></property></Properties>`,
    },
    {
      name: "ppt/slideLayouts/slideLayout2.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
    },
    { name: "ppt/media/quay.png", data: gradientPng(64) },
  ],
});

const percent = async (level: Locator) => Number.parseInt((await level.textContent()) ?? "", 10);

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

for (const language of ["en", "zh-CN"] as const) {
  // protects=a picture in an opened file can be seen larger, whichever way the file is shown; fails_when=a press on the picture or its zoom does nothing
  test(`a picture in a file is zoomed, seen full size and copied (${language})`, async () => {
    const photo = join(sources, "Whiteboard.jpg");
    const deck = join(sources, "Harbour plan.pptx");
    const scans = join(sources, "scans.json");
    await copyFile(join(SCANS, "en-clean.jpg"), photo);
    await writeFile(deck, FINAL_DECK);
    await writeFile(scans, JSON.stringify({ pages: { "1": { lines: ["Revenue"] } } }));
    const { app, window } = await launchApp(dataDir, { scans });
    try {
      await setWindowSize(app, window, 1280, 860);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await addDocuments(window, [photo, deck]);
      const viewer = window.getByTestId("viewer");
      const large = window.getByTestId("picture-viewer");
      const source = window.getByTestId("picture-viewer-source");

      await openDocumentFromAll(window, "Whiteboard");
      const image = viewer.getByTestId("image-picture");
      await expect(image).toBeVisible();
      const level = viewer.getByTestId("image-zoom-level");
      const fitWidth = viewer.getByRole("button", {
        name: translate(language, "viewer.zoom.fitWidth"),
      });
      await expect(fitWidth).toHaveAttribute("aria-pressed", "true");
      const fitted = await percent(level);
      const fittedWidth = (await image.boundingBox())?.width ?? 0;
      await pointAndClick(window, viewer.getByTestId("image-zoom-in"));
      await expect.poll(() => percent(level)).toBeGreaterThan(fitted);
      const larger = await percent(level);
      await pointAndClick(
        window,
        viewer.getByRole("button", { name: translate(language, "viewer.zoom.out") }),
      );
      await expect.poll(() => percent(level)).toBeLessThan(larger);
      await expect(fitWidth).toHaveAttribute("aria-pressed", "false");
      await pointAndClick(window, fitWidth);
      await expect(fitWidth).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => percent(level)).toBe(fitted);
      expect((await image.boundingBox())?.width).toBeCloseTo(fittedWidth, 0);

      const corner = await image.boundingBox();
      if (!corner) throw new Error("The picture isn't on screen.");
      await window.mouse.click(corner.x + 12, corner.y + 12);
      await expect(large).toBeVisible();
      await expect(source).toContainText("Whiteboard");
      const copied = await stubClipboard(window);
      await pointAndClick(window, large.getByTestId("picture-viewer-copy"));
      await expect.poll(async () => Object.keys(await copied())).toContain("image/png");
      await expect(window.getByTestId("copied-line")).toContainText(
        translate(language, "info.copied"),
      );
      await window.keyboard.press("Escape");
      await expect(large).toBeHidden();

      await openDocumentFromAll(window, "Harbour plan");
      await expect(viewer.getByTestId("viewer-deck-refusal")).toHaveText(
        translate(language, "error.deck.protected.final"),
      );
      for (const [number, alt] of [
        ["1", "The east quay"],
        ["2", "The west quay"],
      ] as const) {
        await pointAndClick(window, viewer.getByRole("button", { name: alt }));
        await expect(large).toBeVisible();
        await expect(source).toContainText("Harbour plan");
        await expect(source).toContainText(
          translate(language, "location.slide.one", { range: number }),
        );
        await window.keyboard.press("Escape");
        await expect(large).toBeHidden();
      }
    } finally {
      await app.close();
    }
  });
}
