/**
 * "Import references…" in the Library (#287): the Library's More menu opens
 * the file picker, the export is matched to the Documents there, and the
 * result shows in the Library: what matched, what has no Document yet (with
 * "Add the PDF…"), what couldn't be read, and Undo. In English and Chinese.
 * Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  interceptOpenDialog,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const EXPORTS = join(__dirname, "..", "tests", "fixtures", "references", "exports");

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

/** The exports beside the PDF one of them points to, and two papers the export matches. */
async function writeSources() {
  for (const name of ["library.bib", "library.ris"]) {
    await copyFile(join(EXPORTS, name), join(sources, name));
  }
  await writeFile(join(sources, "notes.txt"), "Buy milk.\nCall the bank.\n");
  await mkdir(join(sources, "files"));
  await writeFile(
    join(sources, "files", "rust-book.pdf"),
    buildPdf([{ lines: ["The Rust Programming Language"] }]),
  );
  const attention = join(sources, "attention.pdf");
  await writeFile(attention, buildPdf([{ lines: ["Attention Is All You Need"] }]));
  const bowler = join(sources, "bowler.pdf");
  await writeFile(
    bowler,
    buildPdf([{ lines: ["Background", "https://doi.org/10.1186/1471-2458-10-456"] }]),
  );
  const halpern = join(sources, "halpern.pdf");
  await writeFile(
    halpern,
    buildPdf([{ lines: ["Chapter 1"] }], {
      info: { Title: "Reasoning about Uncertainty", Author: "Joseph Halpern" },
    }),
  );
  return { attention, bowler, halpern };
}

async function shot(window: Page, name: string) {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/** Opens the sidebar's + and its More, where Import references… is. */
async function openImport(window: Page): Promise<void> {
  await window.getByTestId("plus-menu").click();
  await window.getByTestId("plus-more").click();
}

async function importReferences(window: Page): Promise<void> {
  await openImport(window);
  await window.getByTestId("plus-import-references").click();
}

test("Import references: matched to Documents, the rest kept, Add the PDF, and Undo", async () => {
  const { attention, bowler, halpern } = await writeSources();
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await addDocuments(window, [bowler, halpern]);
    await window.getByTestId("sidebar-all").click();
    await setWindowSize(app, window, 1000, 700);

    // The sidebar's + → More, then the file picker (answered with the export).
    await interceptOpenDialog(app, join(sources, "library.bib"));
    await openImport(window);
    await expect(window.getByTestId("plus-import-references")).toHaveText("Import references…");
    await window.getByTestId("plus-import-references").click();

    const panel = window.getByTestId("reference-import");
    await expect(window.getByTestId("import-summary")).toHaveText("Imported from “library.bib”");
    await expect(window.getByTestId("import-matched").locator("summary")).toHaveText(
      "Matched to Documents: 2",
    );
    await expect(window.getByTestId("import-unmatched").locator("summary")).toContainText(
      "Without a Document: 3",
    );
    // Undo is offered at once, as a line.
    await expect(window.getByTestId("undo-message")).toHaveText(
      "Imported references from “library.bib”",
    );

    // What matched, and how.
    await window.getByTestId("import-matched").locator("summary").click();
    await expect(window.getByTestId("import-matched-row")).toHaveText([
      /A systematic review.* · by DOI/,
      /Reasoning about Uncertainty · by title and year/,
    ]);
    // What didn't, each with "Add the PDF…".
    await window.getByTestId("import-unmatched").locator("summary").click();
    await expect(window.getByTestId("import-unmatched-row")).toHaveCount(3);
    // The export attaches one PDF that is on this computer.
    await expect(window.getByTestId("import-files")).toHaveText(
      "Attached files found on this computer: 1",
    );
    await shot(window, "287-import-en");

    // The panel fits All at the width it is.
    const fits = await panel.evaluate((element) => element.scrollWidth <= element.clientWidth);
    expect(fits).toBe(true);

    // The help is there when it is wanted.
    await window.getByTestId("import-help").locator("summary").click();
    await expect(window.getByTestId("import-help")).toContainText("Zotero: File ▸ Export Library…");

    // The file the export attached becomes a Document.
    await window.getByTestId("import-add-files").click();
    await expect(window.getByTestId("import-files")).toHaveCount(0);
    await expect(window.getByTestId("import-unmatched-row")).toHaveCount(2);

    // "Add the PDF…" gives a reference its Document.
    await interceptOpenDialog(app, attention);
    const attentionRow = window
      .getByTestId("import-unmatched-row")
      .filter({ hasText: "Attention Is All You Need" });
    await attentionRow.getByTestId("import-add-pdf").click();
    await expect(window.getByTestId("import-unmatched-row")).toHaveCount(1);
    await expect(window.getByTestId("import-unmatched").locator("summary")).toContainText(
      "Without a Document: 1",
    );

    // Undo takes the import back: the panel goes, and so do the references it added.
    await window.getByTestId("undo-action").click();
    await expect(panel).toHaveCount(0);

    // Importing again, and once more: the second changes nothing.
    await interceptOpenDialog(app, join(sources, "library.bib"));
    await importReferences(window);
    await expect(window.getByTestId("import-summary")).toHaveText("Imported from “library.bib”");
    await importReferences(window);
    await expect(window.getByTestId("import-summary")).toHaveText(
      "Nothing new: “library.bib” is already imported.",
    );
    await window.getByTestId("import-dismiss").click();
    await expect(panel).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("Import references speaks Chinese, and says why a file can't be imported", async () => {
  const { bowler, halpern } = await writeSources();
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await addDocuments(window, [bowler, halpern]);
    await setLanguage(window, "zh-CN");
    await window.getByTestId("sidebar-all").click();
    await setWindowSize(app, window, 900, 700);

    await openImport(window);
    await expect(window.getByTestId("plus-import-references")).toHaveText("导入引用信息…");
    await interceptOpenDialog(app, join(sources, "library.ris"));
    await window.getByTestId("plus-import-references").click();

    await expect(window.getByTestId("import-summary")).toHaveText("已从“library.ris”导入");
    await expect(window.getByTestId("import-matched").locator("summary")).toHaveText(
      "已匹配到文档：2",
    );
    await expect(window.getByTestId("import-unmatched").locator("summary")).toContainText(
      "还没有文档：3",
    );
    await window.getByTestId("import-unmatched").locator("summary").click();
    await expect(window.getByTestId("import-add-pdf").first()).toHaveText("添加 PDF…");
    await expect(window.getByTestId("undo-message")).toHaveText("已从“library.ris”导入引用信息");
    await shot(window, "287-import-zh");
    const panel = window.getByTestId("reference-import");
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );

    // A file that isn't references says so, with the one thing to do next.
    await interceptOpenDialog(app, join(sources, "notes.txt"));
    await importReferences(window);
    await expect(window.getByTestId("import-failed")).toHaveText(
      "“notes.txt”不是 CSL JSON、BibTeX 或 RIS 文件。· 选择其他文件…",
    );
    await shot(window, "287-import-zh-failed");
    await interceptOpenDialog(app, join(sources, "library.ris"));
    await pointAndClick(window, window.getByTestId("import-another"));
    await expect(window.getByTestId("import-failed")).toHaveCount(0);
    await expect(window.getByTestId("import-unmatched")).toBeVisible();
    await window.getByTestId("import-dismiss").click();
    await expect(panel).toHaveCount(0);
  } finally {
    await app.close();
  }
});
