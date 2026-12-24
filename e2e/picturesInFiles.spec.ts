import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { PICTURED_FORMATS, picturedFile, tableLines } from "../tests/helpers/picturedFiles";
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

async function marked(window: Page, format: (typeof PICTURED_FORMATS)[number]): Promise<void> {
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

for (const format of PICTURED_FORMATS) {
  test(`a figure in a picture in a .${format} is cited, and opens at the picture`, async () => {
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
      entries: [
        { docId, quoteMatch: "Quarterly storage", text: "Quarterly storage costs $1,240 {{H}}." },
      ],
    });
    await newMind(window);
    await askNoteOwnAi(window, "What does quarterly storage cost?");
    const chip = window.getByTestId("mind-editor").getByTestId("citation-chip");
    await expect(window.getByTestId("mind-editor").getByTestId("citation")).toHaveAttribute(
      "data-check",
      "found",
    );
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
