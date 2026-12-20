import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  expectReadyDocuments,
  launchApp,
  newMind,
  openDocumentAt,
  paletteFound,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
  stubClipboard,
} from "./app";

/**
 * "Ask about this" (#101): words selected in a Document go into the composer as a quote chip,
 * from the selection menu, ⌘J or ⌘K; the Question keeps them above its own words, and the chip
 * goes with × or Backspace.
 */

const REPEATED = "Margins recover within two quarters.";
const PAPER = buildPdf([
  { lines: ["Grocers studied across the eleven chains.", REPEATED] },
  { lines: ["Pooling the cuts, the recovery peaks in the second quarter.", REPEATED] },
]);

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

/**
 * The app with the scripted model (none set up with `model: false`), the paper beside a new
 * Mind, and a page's text layer.
 */
async function paperBesideMind({ model = true, name = "Rate cuts", width = 1440 } = {}) {
  const path = join(sources, `${name}.pdf`);
  await writeFile(path, PAPER);
  const { app, window } = await launchApp(dataDir, { fakeChat: true, home });
  await setWindowSize(app, window, width, 900);
  await dismissChatSetup(window);
  if (model) await connectLocalChatModel(window);
  await addDocuments(window, [path]);
  await expectReadyDocuments(window, 1);
  await newMind(window);
  await window.keyboard.type("Margins");
  // Beside the Note, as from a Citation in it.
  await openDocumentAt(window, { documentId: await documentIdOf(window, name) });
  const layer = (page: number) =>
    window.getByTestId("viewer").locator(`[data-page-number="${page}"] .textLayer`);
  await expect(layer(2)).toContainText(REPEATED);
  return { app, window, layer };
}

async function select(window: Page, layer: ReturnType<Page["locator"]>, words: string) {
  const all = words.split(" ");
  await layer.getByText(all.slice(0, 2).join(" ")).first().scrollIntoViewIfNeeded();
  await slideSelect(window, layer, all.slice(0, 2).join(" "), {
    line: layer,
    words: all.slice(-2).join(" "),
  });
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
}

const chips = (window: Page) => window.getByTestId("composer-quote");

// With no model and no AI of the User's there is no assistant to ask in (#3767): the words can be
// added to the note or copied, never asked about.
test("with no AI, the selected words offer no Ask, by the menu, ⌘/ or ⌘K, and ⌘J puts them nowhere", async () => {
  const { window, layer } = await paperBesideMind({ model: false });
  await expect(window.getByTestId("assistant")).toBeHidden();
  await select(window, layer(2), "Margins recover within two quarters");
  await expect(window.getByTestId("viewer-selection-ask")).toHaveCount(0);
  await expect(window.getByTestId("viewer-selection-add")).toBeVisible();
  await expect(window.getByTestId("viewer-selection-copy")).toBeVisible();
  await window.keyboard.press("ControlOrMeta+/");
  await expect(window.getByTestId("viewer-selection-add")).toBeFocused();
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("viewer-selection-menu")).toHaveCount(0);

  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type("the selected text");
  await expect(
    paletteFound(window).filter({ hasText: "Add the selected text to note" }),
  ).toHaveCount(1);
  await expect(
    paletteFound(window).filter({ hasText: "Copy the selected text with its citation" }),
  ).toHaveCount(1);
  await expect(paletteFound(window).filter({ hasText: "Ask about the selected text" })).toHaveCount(
    0,
  );
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("palette-search")).toHaveCount(0);

  await select(window, layer(1), "Grocers studied across the eleven chains");
  await window.keyboard.press("ControlOrMeta+j");
  await expect(window.getByTestId("note-ask-connect")).toBeFocused();
  await expect(window.getByTestId("composer-input")).toBeHidden();
  await expect(chips(window)).toHaveCount(0);
});

test("with no AI, Add to note and Copy with citation stay and Copy works, in Chinese", async () => {
  const { window, layer } = await paperBesideMind({ model: false });
  await setLanguage(window, "zh-CN");

  const copied = await stubClipboard(window);
  await select(window, layer(2), "Margins recover within two quarters");
  await expect(window.getByTestId("viewer-selection-ask")).toHaveCount(0);
  await expect(window.getByTestId("viewer-selection-add")).toHaveText("添加到笔记");
  await expect(window.getByTestId("viewer-selection-copy")).toHaveText("复制（含引用）");
  await pointAndClick(window, window.getByTestId("viewer-selection-copy"));
  await expect(window.getByTestId("copied-line")).toContainText("已复制，含引用");
  expect((await copied())["text/plain"]).toContain("Margins recover within two quarters");
});
