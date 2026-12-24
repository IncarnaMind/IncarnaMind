import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  PICTURED_FORMATS,
  type PicturedFormat,
  picturedFile,
  tableLines,
} from "../tests/helpers/picturedFiles";
import { tablePicture } from "../tests/helpers/tablePicture";
import { expectDocumentStatus } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  newMind,
  removeDataFolder,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * A table pasted as a picture into a deck, a Word file and a PDF (#5038): a Citation of a row in it
 * says it was read from a picture, and opens the slide, the section or the page at the picture.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const FEES = [
  ["Fee", "Amount"],
  ["Quarterly storage", "$1,240"],
  ["Crane hire", "$315"],
  ["Night berth", "$2,075"],
] as const;

let folders: string[];
const folder = async () => {
  const made = await createDataFolder();
  folders.push(made);
  return made;
};
test.beforeEach(() => {
  folders = [];
});
test.afterEach(async () => {
  for (const each of folders) await removeDataFolder(each);
});

/** The share of `mark` that lies over the row of the table quoted, in the picture as drawn. */
async function overRow(mark: Locator, picture: Locator, row: number): Promise<number> {
  const [box, whole] = [await mark.boundingBox(), await picture.boundingBox()];
  if (!box || !whole) return 0;
  const middle = (box.y + box.height / 2 - whole.y) / whole.height;
  return 1 - Math.abs(middle - (0.14 + row * 0.15)) / 0.075;
}

async function marked(window: Page, format: PicturedFormat): Promise<void> {
  const viewer = window.getByTestId("viewer");
  if (format === "docx") {
    const picture = viewer.locator("[data-cited]");
    await expect(picture).toBeInViewport();
    expect(await picture.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe(
      "solid",
    );
    return;
  }
  const mark = viewer.locator("[data-quote-highlight], .textLayer .highlight").first();
  await expect(mark).toBeInViewport();
  if (format === "pptx") {
    const picture = viewer.locator('[data-slide="2"] .viewer-deck-sheet img');
    await expect.poll(() => overRow(mark, picture, 1)).toBeGreaterThan(0.6);
    return;
  }
  await expect(viewer.locator('[data-page-number="2"]')).toBeInViewport();
  await expect(mark).toContainText("Quarterly storage");
}

/** The app with the fees in a file, read, and a Note citing the rows named in one sentence. */
async function openNoteCiting(format: PicturedFormat, rows: readonly string[]) {
  const [dataDir, home, bin, scenario, sources] = await Promise.all([1, 2, 3, 4, 5].map(folder));
  if (!dataDir || !home || !bin || !scenario || !sources) throw new Error("no folders");
  const script = join(home, "scans.json");
  const lines = tableLines(FEES);
  await writeFile(script, JSON.stringify({ pages: { "1": { lines }, "2": { lines } } }));
  const file = join(sources, `Harbour fees.${format}`);
  await writeFile(
    file,
    picturedFile(
      format,
      [
        "The harbour office publishes its fees every spring.",
        "The fees for this year are in the table below.",
      ],
      { drawn: (type) => tablePicture(FEES, type) },
    ),
  );
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: await installOwnAiDriverShim(bin),
    scans: script,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await addDocuments(window, [file]);
  await expectDocumentStatus(window, "Harbour fees", "ready", { timeout: 30_000 });
  const docId = await documentIdOf(window, "Harbour fees");
  await expect
    .poll(
      () =>
        window.evaluate(async (id) => {
          const { incarnamind } = globalThis as unknown as { incarnamind: CoreBridge };
          const read = await incarnamind.readScannedText(id);
          return read.pages.map(({ text }) => text).join("\n");
        }, docId),
      { timeout: 30_000 },
    )
    .toContain("Quarterly storage");

  await writeOwnAiScenario(scenario, {
    mode: "cite-script",
    join: "inline",
    entries: rows.map((citeQuote, at) => ({
      docId,
      quoteMatch: "Quarterly storage",
      citeQuote,
      text: at === 0 ? `${citeQuote} {{H}}` : "{{H}}",
    })),
  });
  await newMind(window);
  await askNoteOwnAi(window, "What are the fees?");
  const editor = window.getByTestId("mind-editor");
  await expect(editor.getByTestId("citation")).toHaveCount(rows.length);
  for (const citation of await editor.getByTestId("citation").all()) {
    await expect(citation).toHaveAttribute("data-check", "found");
  }
  const chip = editor.getByTestId("citation-chip").filter({ visible: true });
  return { app, window, chip, viewer: window.getByTestId("viewer") };
}

for (const format of PICTURED_FORMATS) {
  test(`a figure in a picture in a .${format} is cited, and opens at the picture`, async () => {
    const { app, window, chip } = await openNoteCiting(format, ["Quarterly storage $1,240"]);
    await chip.hover();
    await expect(window.getByTestId("citation-card").getByTestId("citation-scan")).toHaveText(
      "Read from a picture",
    );
    if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `card-${format}.png`) });
    await chip.click();
    await marked(window, format);
    if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `opened-${format}.png`) });
    await app.close();
  });
}

test("two rows of one picture in a Word file, cited together, are both stepped to", async () => {
  const { app, window, chip, viewer } = await openNoteCiting("docx", [
    "Quarterly storage $1,240",
    "Crane hire $315",
  ]);
  await expect(chip).toHaveCount(1);
  await chip.click();
  await expect(viewer.locator("[data-cited]")).toBeInViewport();
  const count = window.getByTestId("quote-steps-count");
  await expect(count).toHaveText("Quote 1 of 2");
  await window.getByTestId("quote-steps-next").click();
  await expect(count).toHaveText("Quote 2 of 2");
  await expect(viewer.locator("[data-cited]")).toBeInViewport();
  await app.close();
});

test("a deck opens at a picture's line further down than the window, and Find finds its words", async () => {
  const { app, window, chip, viewer } = await openNoteCiting("pptx", ["Night berth $2,075"]);
  await setWindowSize(app, window, 1440, 500);
  await chip.click();
  await expect(viewer.locator("[data-quote-highlight]").first()).toBeInViewport({ ratio: 1 });

  await window.getByTestId("viewer-slides").click({ position: { x: 4, y: 4 } });
  await window.keyboard.press("ControlOrMeta+f");
  await viewer.getByTestId("viewer-find-field").fill("crane hire $315");
  await expect(viewer.getByTestId("viewer-find-count")).toHaveText("1 of 1");
  const picture = viewer.locator('[data-slide="2"] .viewer-deck-sheet img');
  const middle = await window.evaluate(() => {
    const [range] = CSS.highlights.get("viewer-find-current")?.values() ?? [];
    const box = range instanceof Range ? range.getBoundingClientRect() : null;
    return box && box.width > 0 ? box.top + box.height / 2 : null;
  });
  const whole = await picture.boundingBox();
  if (middle === null || !whole) throw new Error("nothing found on the picture");
  expect(Math.abs((middle - whole.y) / whole.height - (0.14 + 2 * 0.15))).toBeLessThan(0.04);
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, "find-pptx.png") });
  await app.close();
});
