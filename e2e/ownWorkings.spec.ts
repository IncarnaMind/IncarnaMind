import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import { allPage, documentInAll, openAll, openAllItemMenu, showAllAs } from "./all";
import {
  addDocuments,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
} from "./ownAiStandIn";

/*
 * A Document the User keeps as their own workings (#897): "Don't cite this
 * Document" in the shared Document menu, in All, a "Not cited" label in its
 * row, Undo by the undo line and ⌘Z, and, in a check of a sentence only that
 * file states, the card's own line. Set INCARNAMIND_SCREENSHOTS to a folder to
 * also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (target: Page | Locator, name: string) => {
  if (SCREENSHOTS) await target.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const REPORT = buildPdf([
  { lines: ["Annual report", "Revenue was $1,482.6 million in 2025, up from $1,231.0 million."] },
]);
const FIGURE = "Penguins nest on the harbour cliffs.";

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

async function addReportAndWorkings(window: Page) {
  await writeFile(join(sources, "Annual report.pdf"), REPORT);
  await writeFile(
    join(sources, "Workings.csv"),
    "Item,2024,2025\nRevenue (USD million),1231.0,1482.6\nOperating margin,0.18,0.21\n",
  );
  await writeFile(join(sources, "Field notes.txt"), `${FIGURE}\n`);
  await dismissChatSetup(window);
  await addDocuments(window, [
    join(sources, "Annual report.pdf"),
    join(sources, "Workings.csv"),
    join(sources, "Field notes.txt"),
  ]);
}

/** All, as a list: each Document's row, its labels in their own column. */
async function showList(window: Page): Promise<void> {
  await openAll(window);
  await showAllAs(window, "list");
}

/** Runs a command from a Document's ⋯ in All, checking its words first when given. */
async function fromMenu(window: Page, row: Locator, command: string): Promise<Locator> {
  const menu = await openAllItemMenu(window, row);
  const item = menu.getByTestId(command);
  await expect(item).toBeVisible();
  return item;
}

async function labelBoxes(row: Locator) {
  const [name, label, box] = await Promise.all([
    row.getByTestId("all-open").boundingBox(),
    row.getByTestId("document-not-cited").boundingBox(),
    row.boundingBox(),
  ]);
  if (!name || !label || !box) throw new Error("The row isn't laid out.");
  return { name, label, row: box };
}

test("Don't cite this Document in All: the label shows in its row, Undo and ⌘Z take it back, and the menu says Cite this Document again", async () => {
  const { window } = await launchApp(dataDir);
  await addReportAndWorkings(window);
  await assertNoBuiltInChatModel(window);
  await showList(window);
  const workings = documentInAll(window, "Workings");
  const report = documentInAll(window, "Annual report");
  const label = workings.getByTestId("document-not-cited");
  await expect(label).toHaveCount(0);

  const item = await fromMenu(window, workings, "document.dontCite");
  await expect(item).toHaveText("Don’t cite this Document");
  await expect(item).toHaveAttribute(
    "title",
    "Read for context only: never cited or used as evidence.",
  );
  await expect(window.getByTestId("document.citeAgain")).toHaveCount(0);
  await pointAndClick(window, item);

  await expect(label).toHaveText("Not cited");
  await expect(report.getByTestId("document-not-cited")).toHaveCount(0);
  const undo = window.getByTestId("undo-line");
  await expect(undo.getByTestId("undo-message")).toHaveText("“Workings” won’t be cited");
  const boxes = await labelBoxes(workings);
  expect(boxes.label.x).toBeGreaterThanOrEqual(boxes.name.x + boxes.name.width);
  expect(boxes.label.x + boxes.label.width).toBeLessThanOrEqual(boxes.row.x + boxes.row.width);
  expect(boxes.label.height).toBeLessThanOrEqual(boxes.row.height);
  await screenshot(allPage(window), "not-cited-all-en");

  await window.keyboard.press("ControlOrMeta+z");
  await expect(label).toHaveCount(0);
  await pointAndClick(window, await fromMenu(window, workings, "document.dontCite"));
  await expect(label).toBeVisible();
  const again = await fromMenu(window, workings, "document.citeAgain");
  await expect(again).toHaveText("Cite this Document again");
  await expect(window.getByTestId("document.dontCite")).toHaveCount(0);
  await pointAndClick(window, again);
  await expect(label).toHaveCount(0);
  await expect(undo.getByTestId("undo-message")).toHaveText("“Workings” can be cited again");
  await undo.getByTestId("undo-action").click();
  await expect(label).toBeVisible();
});

test("In Chinese, at a narrow window: the same menu item and label, and one Undo for several Documents", async () => {
  const { app, window } = await launchApp(dataDir);
  await addReportAndWorkings(window);
  await assertNoBuiltInChatModel(window);
  await setLanguage(window, "zh-CN");
  await setWindowSize(app, window, 900, 720);
  await showList(window);
  const workings = documentInAll(window, "Workings");
  const notes = documentInAll(window, "Field notes");
  const item = await fromMenu(window, workings, "document.dontCite");
  await expect(item).toHaveText("不作为引用来源");
  await expect(item).toHaveAttribute("title", "只用来理解问题，不会被引用，也不作为核对依据。");
  await pointAndClick(window, item);
  const label = workings.getByTestId("document-not-cited");
  await expect(label).toHaveText("不引用");
  await expect(window.getByTestId("undo-line").getByTestId("undo-message")).toHaveText(
    "“Workings”不再作为引用来源",
  );
  const boxes = await labelBoxes(workings);
  expect(boxes.label.x).toBeGreaterThanOrEqual(boxes.name.x + boxes.name.width);
  expect(boxes.label.x + boxes.label.width).toBeLessThanOrEqual(boxes.row.x + boxes.row.width);
  expect(boxes.label.height).toBeLessThan(24);
  await screenshot(allPage(window), "not-cited-all-zh-narrow");

  await window.keyboard.press("ControlOrMeta+z");
  await expect(label).toHaveCount(0);
  await pointAndClick(window, workings.getByTestId("all-open"), { modifiers: ["ControlOrMeta"] });
  await pointAndClick(window, notes.getByTestId("all-open"), { modifiers: ["ControlOrMeta"] });
  await pointAndClick(window, await fromMenu(window, notes, "document.dontCite"));
  await expect(notes.getByTestId("document-not-cited")).toHaveText("不引用");
  await expect(label).toHaveText("不引用");
  await expect(window.getByTestId("undo-line").getByTestId("undo-message")).toHaveText(
    "2 个文档不再作为引用来源",
  );
  await window.keyboard.press("ControlOrMeta+z");
  await expect(label).toHaveCount(0);
  await expect(notes.getByTestId("document-not-cited")).toHaveCount(0);
});

test("In All, marking the first Document moves no column", async () => {
  const { window } = await launchApp(dataDir);
  await addReportAndWorkings(window);
  await assertNoBuiltInChatModel(window);
  await showList(window);
  const workings = documentInAll(window, "Workings");
  const report = documentInAll(window, "Annual report");
  await expect(workings).toBeVisible();
  const columns = async () => {
    const boxes = await Promise.all(
      [workings, report].flatMap((row) =>
        ["all-open", "all-folder", "all-opened"].map(
          async (id) => (await row.getByTestId(id).boundingBox())?.x,
        ),
      ),
    );
    if (boxes.some((x) => x === undefined)) throw new Error("A column isn't laid out.");
    return boxes;
  };
  const before = await columns();

  await pointAndClick(window, await fromMenu(window, workings, "document.dontCite"));
  await expect(workings.getByTestId("document-not-cited")).toBeVisible();

  expect(await columns()).toEqual(before);
});

test("A long name gives way before the label, with an ellipsis, in All", async () => {
  const { app, window } = await launchApp(dataDir);
  const long = `Harbour sediment survey, east basin transects, combined field notes and the committee's comments on the revised method, final version for the board`;
  await writeFile(join(sources, `${long}.txt`), "Spring tides come twice a month.\n");
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await addDocuments(window, [join(sources, `${long}.txt`)]);
  await setWindowSize(app, window, 900, 720);
  await showList(window);
  const row = documentInAll(window, long);
  await pointAndClick(window, await fromMenu(window, row, "document.dontCite"));
  const label = row.getByTestId("document-not-cited");
  await expect(label).toBeVisible();
  const name = row.getByTestId("all-open");
  expect(await name.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  const boxes = await labelBoxes(row);
  expect(boxes.name.x + boxes.name.width).toBeLessThanOrEqual(boxes.label.x);
  expect(boxes.label.x + boxes.label.width).toBeLessThanOrEqual(boxes.row.x + boxes.row.width);
  expect(boxes.label.width).toBeGreaterThan(30);
});

test("A sentence only the marked file states is Unsupported, and its card says so, in English and Chinese", async () => {
  const binDir = await createDataFolder();
  const scenarioDir = await createDataFolder();
  try {
    const claudeBin = await installOwnAiDriverShim(binDir);
    const { window } = await launchApp(dataDir, {
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    await addReportAndWorkings(window);
    await connectOwnAiStandIn(window);
    await showList(window);
    const notes = documentInAll(window, "Field notes");
    await pointAndClick(window, await fromMenu(window, notes, "document.dontCite"));
    await expect(notes.getByTestId("document-not-cited")).toBeVisible();

    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type(FIGURE);
    const line = editor.locator(":scope > p").first();
    await expect(line).toHaveText(FIGURE);
    await checkNote(window);

    const mark = window.getByTestId("claim-mark");
    await expect(mark).toHaveAttribute("data-check", "unsupported");
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await expect(card.getByTestId("claim-badge")).toHaveText("Needs a look · Unsupported");
    await expect(card.getByTestId("claim-own-workings")).toHaveText(
      "Only your own working file says this.",
    );
    await expect(card.getByTestId("claim-nothing")).toHaveCount(0);
    await screenshot(window, "not-cited-card-en");

    await setLanguage(window, "zh-CN");
    await expect(card.getByTestId("claim-own-workings")).toHaveText("只有你自己的工作文件这样写。");
    await screenshot(window, "not-cited-card-zh");
  } finally {
    await removeDataFolder(binDir);
    await removeDataFolder(scenarioDir);
  }
});
