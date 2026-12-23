/**
 * A figure corrected on a slide that the deck still says in its speaker notes (#5062): a line over
 * the deck names it and where, goes with the correction's Undo, stays while the deck is what was
 * written, and goes once another program corrects the notes. English and Chinese. Set
 * INCARNAMIND_SCREENSHOTS to a folder to keep a picture of it.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { part, unzip } from "../tests/helpers/docx";
import { para, pptxOf, rel, sp, txBody, xfrm } from "../tests/helpers/pptx";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

const NAME = "Harbour results.pptx";
const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;

/** One slide that says a figure, with speaker notes. */
const deckOf = (words: string, notes: string) => {
  const line = (text: string) =>
    para([`<a:r><a:rPr lang="en-GB" sz="2400"/><a:t>${text}</a:t></a:r>`]);
  return pptxOf({
    slides: [
      {
        shapes: sp({
          id: 3,
          name: "Revenue",
          txBox: true,
          spPr: xfrm(457200, 1300000, 7200000, 600000),
          body: txBody(line(words), `<a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr>`),
        }),
        rels: rel("rNotes", "notesSlide", "../notesSlides/notesSlide1.xml"),
      },
    ],
    parts: [
      {
        name: "_rels/.rels",
        data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "officeDocument", "ppt/presentation.xml")}</Relationships>`,
      },
      {
        name: "ppt/notesSlides/notesSlide1.xml",
        data: `<p:notes ${NS}><p:cSld><p:spTree>${sp({ id: 2, name: "Notes", ph: '<p:ph type="body" idx="1"/>', body: txBody(line(notes)) })}</p:spTree></p:cSld></p:notes>`,
      },
    ],
  });
};

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  [dataDir, sources, home] = [
    await createDataFolder(),
    await createDataFolder(),
    await createDataFolder(),
  ];
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, home]) await removeDataFolder(folder);
});

async function opened(language: "en" | "zh-CN", deck: Uint8Array) {
  const path = join(sources, NAME);
  await writeFile(path, deck);
  const { app, window } = await launchApp(dataDir, { home });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await setLanguage(window, language);
  await addDocuments(window, [path]);
  await openDocumentFromAll(window, "Harbour results");
  await expect(window.getByTestId("viewer-slides")).toHaveAttribute("data-drawn", "yes");
  return {
    app,
    window,
    path,
    slideText: async () => part(unzip(await readFile(path)), "ppt/slides/slide1.xml"),
  };
}

/** Types over a figure on the slide: a double click opens the text, another takes the word. */
async function correct(window: Page, line: string, from: string, to: string) {
  const slide = window.getByTestId("viewer-slide-editor");
  await slide.getByText(line).dblclick();
  const typing = slide.locator('[contenteditable="true"]');
  await expect(typing).toBeFocused();
  await typing.evaluate((element, words) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(words) ?? -1;
      if (at >= 0) getSelection()?.setBaseAndExtent(node, at, node, at + words.length);
    }
  }, from);
  await window.keyboard.type(to);
  await window.keyboard.press("Escape");
}

async function still(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (folder) await window.screenshot({ path: join(folder, `${name}.png`) });
}

const lineOver = (window: Page) => window.getByTestId("viewer-deck-left-figures");

test("a corrected figure still in the speaker notes is named over the deck, until it isn't there", async () => {
  const words = "Revenue was 4.2 million in the third quarter.";
  const { app, window, path, slideText } = await opened(
    "en",
    deckOf(words, "Say that 4.2 million is the best quarter so far."),
  );
  try {
    await correct(window, words, "4.2", "4.8");
    await expect.poll(slideText).toContain("4.8 million");
    await expect(lineOver(window)).toHaveText(
      "4.2 million is still in the speaker notes. Change it in PowerPoint.",
    );
    await still(window, "deck-left-figure-en");

    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(slideText).toContain("4.2 million");
    await expect(lineOver(window)).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(lineOver(window)).toBeVisible();

    // Written by hand again, about something else: the figure is still in the notes.
    await correct(window, words.replace("4.2", "4.8"), "third", "fourth");
    await expect.poll(slideText).toContain("fourth");
    await expect(lineOver(window)).toBeVisible();

    await writeFile(path, deckOf(words.replace("4.2", "4.8"), "Say that 4.8 million is the best."));
    await expect(lineOver(window)).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("the same line in Chinese", async () => {
  const words = "第三季度营业收入为 4.2 亿元。";
  const { app, window } = await opened("zh-CN", deckOf(words, "请强调 4.2 亿元是历史新高。"));
  try {
    await correct(window, words, "4.2", "4.8");
    await expect(lineOver(window)).toHaveText(
      "演讲者备注里仍是 4.2 亿元，请在 PowerPoint 中修改。",
    );
    await still(window, "deck-left-figure-zh");
  } finally {
    await app.close();
  }
});
