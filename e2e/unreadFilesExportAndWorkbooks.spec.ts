import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { MAX_ROWS } from "../src/core/documents/formats/grid";
import { parseCsv } from "../tests/helpers/csv";
import { lockedPdf } from "../tests/helpers/lockedPdf";
import { xlsxOf } from "../tests/helpers/office";
import { buildPdf } from "../tests/helpers/pdf";
import { documentInAll, openAll, openDocumentFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  launchApp,
  nameMind,
  newMind,
  openExportMore,
  openExportOptions,
  pointAndClick,
  removeDataFolder,
  savedLine,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
  slideSelect,
} from "./app";
import {
  assertNoBuiltInChatModel,
  checkSelectionOnOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
} from "./ownAiStandIn";

/**
 * Unreadable files on export and partial workbook reads (#740, #4670):
 * - An export keeps unread files out of Markdown, counts them with Show on the Saved line (opening Check card), and lists them in the Check record CSV, in EN and zh-CN.
 * - A workbook with hidden sheets and rows past the reading limit names them in the unread list, updates after reading hidden sheets, and restores on Undo, in EN and zh-CN.
 */

let dataDir: string;
let library: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  library = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(library);
});

const FILES: Record<string, string | Uint8Array> = {
  "Tides.txt": "Spring tides happen at new moon and at full moon.\n",
  "Old/Contract.doc": "binary",
  "Locked.pdf": lockedPdf(["Harbour fees rise in May."], "harbour"),
  "Scan.pdf": buildPdf([{ image: true }]),
};

const SENTENCE = "Spring tides happen at new and full moon.";

const WORDS = {
  en: {
    count: "3 files couldn’t be read",
    show: "Show",
    reasons: [
      ["Contract.doc", /Format not read yet \(\.doc\)/],
      ["Locked.pdf", /Locked with a password/],
      ["Scan.pdf", /A scan with no text that could be recognized/],
    ],
    checkRecord: "What couldn’t be read",
  },
  "zh-CN": {
    count: "3 个文件未能读取",
    show: "查看",
    reasons: [
      ["Contract.doc", /暂不支持此格式（\.doc）/],
      ["Locked.pdf", /已加密/],
      ["Scan.pdf", /扫描件，未识别出文字/],
    ],
    checkRecord: "未能读取的文件",
  },
} as const;

const WORKBOOK = () =>
  xlsxOf([
    { name: "Visible", rows: [["Region"]] },
    { name: "Q3 raw", state: "hidden", rows: [["Secret"], ["1"]] },
    { name: "Q4 raw", state: "veryHidden", rows: [["Secret"], ["2"]] },
    {
      name: "Big",
      rows: Array.from({ length: MAX_ROWS + 5 }, (_, index) => [`R${index + 1}`, index]),
    },
    { name: "After", rows: [["never read"]] },
  ]);

async function writeAndLink(
  window: Page,
  files: Record<string, string | Uint8Array>,
): Promise<void> {
  for (const [name, contents] of Object.entries(files)) {
    const path = join(library, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, contents);
  }
  await window.evaluate(async (path) => {
    await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addLinkedFolder(path);
  }, library);
  await expect
    .poll(
      () =>
        window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const [linked] = await bridge.listLinkedFolders();
          const documents = await bridge.listDocuments();
          return (
            linked?.status === "watching" &&
            documents.length > 0 &&
            documents.every((each) => each.status !== "queued" && each.status !== "extracting")
          );
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
}

for (const language of ["en", "zh-CN"] as const) {
  test(`an export says nothing about the files the checks couldn’t read, and its Saved line counts them with Show (${language})`, async () => {
    test.setTimeout(180_000);
    const out = await createDataFolder();
    try {
      const { app, window } = await launchWithOwnAi(dataDir, { home: library });
      try {
        await setWindowSize(app, window, 1440, 900);
        await dismissChatSetup(window);
        await connectOwnAiStandIn(window);
        await setLanguage(window, language);
        await writeAndLink(window, FILES);

        await newMind(window);
        await nameMind(window, "Harbour");
        const editor = window.getByTestId("mind-editor").filter({ visible: true });
        await editor.click();
        await window.keyboard.type(SENTENCE);
        const line = editor.locator(":scope > p").first();
        await expect(line).toHaveText(SENTENCE);
        await slideSelect(window, line, "Spring tides", { line, words: "full moon." });
        await checkSelectionOnOwnAi(window, language);
        await expect(window.getByTestId("claim-mark")).toHaveCount(1, { timeout: 30_000 });
        await expect(window.getByTestId("claim-mark")).not.toHaveAttribute(
          "data-check",
          "checking",
          { timeout: 30_000 },
        );
        await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });

        await setOutputLocation(window, out);

        // Export options have no switch that would put the files in the exported file.
        await openExportOptions(window);
        await expect(window.getByTestId("export-unread-names")).toHaveCount(0);
        await pointAndClick(window, window.getByTestId("export-options-close"));

        await exportFromMenu(window, "markdown");
        const done = window.getByTestId("export-result").getByTestId("export-done");
        await expect(done).toContainText(savedLine("Harbour.md", out, language), {
          timeout: 30_000,
        });
        await expect(done.getByTestId("export-unread")).toContainText(WORDS[language].count);
        await expect(done.getByTestId("export-unread-show")).toHaveText(WORDS[language].show);
        const exported = await readFile(join(out, "Harbour.md"), "utf8");
        expect(exported).toContain(SENTENCE);
        expect(exported).not.toContain(WORDS[language].checkRecord);
        expect(exported).not.toContain(WORDS[language].count);
        for (const [name, reason] of WORDS[language].reasons) {
          expect(exported).not.toContain(name);
          expect(exported).not.toMatch(reason);
        }

        await pointAndClick(window, done.getByTestId("export-unread-show"));
        const card = window.getByTestId("check-card");
        await expect(card).toBeVisible();
        const unread = card.getByTestId("checks-unread");
        await expect(unread).toContainText(WORDS[language].count);
        await pointAndClick(window, unread.getByTestId("checks-unread-show"));
        const rows = unread.getByTestId("unread-file");
        await expect(rows).toHaveCount(3);
        for (const [name, reason] of WORDS[language].reasons) {
          await expect(rows.filter({ hasText: name })).toHaveText(reason);
        }

        // The Check record CSV keeps the unreadable file names for audit.
        const more = await openExportMore(window);
        await expect(more.getByTestId("export-check-record")).toBeVisible();
        await pointAndClick(window, more.getByTestId("export-check-record"));
        await expect(done).toContainText(language === "en" ? "and its CSV" : "和 CSV 文件", {
          timeout: 30_000,
        });
        const csvName = (await readdir(out)).find((name) => name.endsWith(".csv"));
        const csv = await readFile(join(out, csvName ?? ""), "utf8");
        const record = parseCsv(csv).find((each) => each[0] === WORDS[language].checkRecord);
        expect(record?.[1]).toContain(WORDS[language].count);
        for (const [name] of WORDS[language].reasons) expect(record?.[1]).toContain(name);
      } finally {
        await app.close();
      }
    } finally {
      await removeDataFolder(out);
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`the list names the sheets and rows a workbook didn’t read (${language})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir, { home: library });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await writeAndLink(window, { ...FILES, "Budget 2026.xlsx": WORKBOOK() });

      await openAll(window);
      const line = window.getByTestId("all-unread");
      await expect(line).toContainText(
        language === "en" ? "4 files couldn’t be read" : "4 个文件未能读取",
      );
      await pointAndClick(window, line.getByTestId("all-unread-show"));
      const row = line.getByTestId("unread-file").filter({ hasText: "Budget 2026.xlsx" });
      await expect(row).toHaveAttribute("data-reason", "parts");
      await expect(row).toHaveText(
        language === "en"
          ? /the hidden sheets “Q3 raw”, “Q4 raw” weren’t read; “Big”: rows 20,000\+ weren’t read; “After”: the whole sheet wasn’t read/
          : /隐藏工作表“Q3 raw”、“Q4 raw”未读取；“Big”：第 20,000 行及之后的内容未读取；“After”：整张工作表未读取/,
      );

      // The Document's menu reads it again with the hidden sheets, leaving only the truncated rows.
      const document = documentInAll(window, "Budget 2026");
      await document.hover();
      await pointAndClick(window, document.getByTestId("document-file-menu"));
      const menu = window.getByTestId("document-file-actions").filter({ visible: true });
      await expect(menu.getByTestId("document.readHiddenSheets")).toBeVisible();
      await pointAndClick(window, menu.getByTestId("document.readHiddenSheets"));
      await expect(row).not.toContainText(language === "en" ? "hidden sheet" : "隐藏工作表", {
        timeout: 60_000,
      });
      await expect(row).toHaveText(
        language === "en"
          ? /“Big”: rows 20,000\+ weren’t read; “After”: the whole sheet wasn’t read/
          : /“Big”：第 20,000 行及之后的内容未读取；“After”：整张工作表未读取/,
      );

      // The viewer shows the sheets that were hidden too.
      await openDocumentFromAll(window, "Budget 2026");
      await expect(
        window.getByTestId("viewer-sheet-tab").filter({ hasText: "Q3 raw" }),
      ).toBeVisible();

      // Undo reads it again without them, and the unread list in All says so again.
      await window.keyboard.press("ControlOrMeta+z");
      await openAll(window);
      await expect(line).toContainText(
        language === "en" ? "4 files couldn’t be read" : "4 个文件未能读取",
      );
      if ((await line.getByTestId("unread-file").count()) === 0) {
        await pointAndClick(window, line.getByTestId("all-unread-show"));
      }
      await expect(row).toContainText(language === "en" ? "hidden sheet" : "隐藏工作表", {
        timeout: 60_000,
      });

      // The row itself offers them too.
      await pointAndClick(window, row.getByTestId("unread-file-hidden-sheets"));
      await expect(row).not.toContainText(language === "en" ? "hidden sheet" : "隐藏工作表", {
        timeout: 60_000,
      });
    } finally {
      await app.close();
    }
  });
}
