import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { xlsxPackage } from "../tests/helpers/office";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  motionSettled,
  openDocumentAt,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stubClipboard,
} from "./app";

/*
 * A workbook whose formulas have no saved result, as a script that writes formulas leaves them
 * (#1514, #3963), shows what IncarnaMind worked them out to, from a hidden sheet too, never 0, and
 * says so once above the sheet's tabs; a formula it can't work out is a dash with "No saved value"
 * on hover, and the same line says how to get it.
 * A formula with a saved result, 0 too, shows it. Copied, a range gives what the sheet shows. Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save a screenshot.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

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

for (const [language, said, worked] of [
  [
    "en",
    "No saved value",
    "Worked out 4 formula results the file didn’t save (1 from the hidden sheet “Rates”). 1 couldn’t be worked out: open and save the file in Excel.",
  ],
  [
    "zh-CN",
    "无保存的值",
    "已算出文件未保存的 4 个公式结果（其中 1 个用到隐藏工作表“Rates”）。另有 1 个无法算出：请在 Excel 中打开文件并保存。",
  ],
] as const) {
  test(`a formula with no saved result shows what it works out to, not 0 (${language})`, async () => {
    const text = (ref: string, value: string) =>
      `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
    const sheet = [
      "<sheetData>",
      `<row r="1">${text("A1", "Shipments")}${text("B1", "March")}${text("C1", "April")}</row>`,
      `<row r="2">${text("A2", "Europe")}<c r="B2"><v>128400</v></c><c r="C2"><v>96200</v></c></row>`,
      `<row r="3">${text("A3", "Total")}<c r="B3"><f>SUM(B2:B2)</f><v></v></c><c r="C3"><f>SUM(C2:C2)</f></c><c r="D3"><f>SUM(B2:C2)</f><v>0</v></c></row>`,
      `<row r="4">${text("A4", "Net")}<c r="B4"><f>B2-C2</f></c></row>`,
      `<row r="5">${text("A5", "Looked up")}<c r="B5"><f>NOSUCHFUNCTION(B2)</f></c></row>`,
      `<row r="6">${text("A6", "Fee")}<c r="B6"><f>B2*Rates!A1</f></c></row>`,
      "</sheetData>",
    ].join("");
    const rates = '<sheetData><row r="1"><c r="A1"><v>0.5</v></c></row></sheetData>';
    const file = join(sources, "Shipments.xlsx");
    await writeFile(
      file,
      xlsxPackage({
        sheets: [
          { name: "Totals", xml: sheet },
          { name: "Rates", xml: rates, state: "hidden" },
        ],
      }),
    );
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [file]);
    await openDocumentAt(window, { documentId: await documentIdOf(window, "Shipments") });

    const grid = window.getByTestId("viewer").getByTestId("viewer-grid");
    await expect(grid.locator('td[data-ref="B2"]')).toHaveText("128400");
    const cell = (ref: string) => grid.locator(`td[data-ref="${ref}"]`);
    await expect(cell("B3")).toHaveText("128400");
    await expect(cell("C3")).toHaveText("96200");
    await expect(cell("B4")).toHaveText("32200");
    await expect(cell("D3")).toHaveText("0");
    // Worked out from the hidden sheet, which isn't shown.
    await expect(cell("B6")).toHaveText("64200");
    // One it can't work out is a dash, never the words, with them on hover and for a screen reader.
    await expect(cell("B5")).toHaveText("\u2014");
    await expect(cell("B5")).toHaveAttribute("title", said);
    await expect(cell("B5")).toHaveAttribute("aria-label", said);
    const viewer = window.getByTestId("viewer");
    await expect(viewer.getByTestId("viewer-sheet-worked")).toHaveText(worked);
    await expect(viewer.getByTestId("viewer-sheet-not-worked")).toHaveCount(0);
    await screenshot(window, `xlsx-no-value-${language === "en" ? "en" : "zh"}`);
    if (process.env.INCARNAMIND_KEEP_ARTIFACTS === "1")
      await window.screenshot({ path: test.info().outputPath(`worked-values-${language}.png`) });

    const copied = await stubClipboard(window);
    await motionSettled(window);
    const from = await cell("A3").boundingBox();
    const to = await cell("B4").boundingBox();
    if (!from || !to) throw new Error("The cells to copy aren't in view.");
    await window.mouse.move(from.x + 6, from.y + 6, { steps: 4 });
    await window.mouse.down();
    await window.mouse.move(to.x + to.width - 6, to.y + to.height - 6, { steps: 12 });
    await window.mouse.up();
    await pointAndClick(window, window.getByTestId("viewer-selection-copy"));
    await expect
      .poll(async () => (await copied())["text/plain"] ?? "")
      .toContain("Total\t128400\nNet\t32200");
    await app.close();
  });
}
