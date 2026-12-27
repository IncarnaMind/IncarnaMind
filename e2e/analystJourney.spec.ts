import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { parseCsv } from "../tests/helpers/csv";
import { part, unzip } from "../tests/helpers/docx";
import { WorkbookBuilder } from "../tests/helpers/financeWorkbooks";
import { paragraph, wordFile } from "../tests/helpers/word";
import { expectDocumentStatus, openDocumentFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  launchApp,
  openExportMore,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import {
  addFilesToOpenFolderInUi,
  connectClaudeCodeInUi,
  createFolderInUi,
  createStepTimer,
  openFigureScheduleInUi,
  prepareClaudeCodeShim,
  setOutputFolderInUi,
} from "./journeyHelpers";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";
import { pdfText } from "./pdfText";

/*
 * Whole-task journey 3 — Analyst, English (#332):
 * 50 company filings plus a financial model workbook are added to a Folder; a draft Word report
 * is checked against them with the User's own AI over MCP. After a full app restart, the Analyst
 * follows a checked figure from the draft straight to its highlighted cell in the workbook, opens
 * the draft as a Note to save the check record (PDF + CSV), exports the Note to Word (.docx), and
 * exports the Figure schedule to Excel (.xlsx). Every saved file is read back on disk.
 */

const FILING_COUNT = 50;

function makeFiling(index: number): { name: string; text: string } {
  const num = String(index).padStart(2, "0");
  if (index === 1) {
    return {
      name: `Filing ${num} - Northport Logistics.md`,
      text: [
        "# Filing 01 — Northport Logistics Q4",
        "",
        "Northport Logistics reported Q4 freight revenue of $48.5 million and fleet utilization of 91%.",
      ].join("\n"),
    };
  }
  if (index === FILING_COUNT) {
    return {
      name: `Filing ${num} - Harbour Energy.md`,
      text: [
        "# Filing 50 — Harbour Energy Annual",
        "",
        "Harbour Energy recorded annual capital expenditure of $12.4 million across six berths.",
      ].join("\n"),
    };
  }
  return {
    name: `Filing ${num} - Sector Issuer ${num}.md`,
    text: [
      `# Filing ${num} — Sector Issuer ${num}`,
      "",
      `Issuer ${num} handled ${100 + index},000 tonnes of coastal cargo with ${10 + (index % 9)}% operating margin.`,
    ].join("\n"),
  };
}

function financialModel(): Buffer {
  const book = new WorkbookBuilder();
  book
    .sheet("Summary")
    .text("A1", "Metric")
    .text("B1", "2025")
    .text("C1", "2026")
    .text("A2", "Freight revenue")
    .number("B2", 44000)
    .number("C2", 48500)
    .text("A3", "Terminal costs")
    .number("B3", 29000)
    .number("C3", 31200)
    .text("A4", "Operating profit")
    .formula("B4", "B2-B3", 15000)
    .formula("C4", "C2-C3", 17300)
    .text("A5", "Capital spend")
    .number("B5", 11000)
    .number("C5", 12400);
  return book.xlsx();
}

const SUPPORTED_FILING_1 =
  "Northport Logistics reported Q4 freight revenue of $48.5 million and fleet utilization of 91%.";
const SUPPORTED_MODEL = "Operating profit reached 17300 from 15000 in the Summary model.";
const CONTRADICTED_FILING_50 =
  "Harbour Energy recorded annual capital expenditure of $19.8 million across six berths.";
const UNSUPPORTED_CLAIM = "Arctic drydock leasing rose by 37% in November.";

const DRAFT_REPORT = wordFile({
  body: [
    paragraph(SUPPORTED_FILING_1),
    paragraph(SUPPORTED_MODEL),
    paragraph(CONTRADICTED_FILING_50),
    paragraph(UNSUPPORTED_CLAIM),
  ].join(""),
});

let dataDir: string;
let sources: string;
let out: string;
let home: string;
let bin: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  out = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources, out, home, bin, scenarioDir]) {
    await removeDataFolder(dir);
  }
});

test("Journey 3 — Analyst (English): 50 filings + workbook, draft checked, figure followed to cell, restart, check record PDF+CSV, Word and Excel saved", async () => {
  test.setTimeout(360_000);
  const timer = createStepTimer("analyst");

  const filingPaths: string[] = [];
  for (let i = 1; i <= FILING_COUNT; i += 1) {
    const filing = makeFiling(i);
    const full = join(sources, filing.name);
    await writeFile(full, filing.text);
    filingPaths.push(full);
  }
  const modelPath = join(sources, "Financial Model.xlsx");
  const reportPath = join(sources, "Q4 Sector Brief.docx");
  await writeFile(modelPath, financialModel());
  await writeFile(reportPath, DRAFT_REPORT);
  const claude = await prepareClaudeCodeShim(home, bin);

  const launchOpts = {
    home,
    ownAi: claude,
    agentApps: [bin],
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  };

  let running = await timer.step("launch app", async () => {
    const started = await launchApp(dataDir, launchOpts);
    await setWindowSize(started.app, started.window, 1440, 900);
    await dismissChatSetup(started.window);
    await assertNoBuiltInChatModel(started.window);
    return started;
  });

  try {
    await timer.step("connect Claude Code and set output folder in Settings", async () => {
      await connectClaudeCodeInUi(running.window);
      await setOutputFolderInUi(running.app, running.window, out);
    });

    await timer.step("create Folder and add 50 filings, workbook, and draft report", async () => {
      await createFolderInUi(running.window, "Q4 Maritime Coverage");
      await addFilesToOpenFolderInUi(running.app, running.window, [
        ...filingPaths,
        modelPath,
        reportPath,
      ]);
      // Confirm the first filing, last filing, workbook, and draft report all reach Ready.
      for (const name of [
        "Filing 01 - Northport Logistics",
        "Filing 50 - Harbour Energy",
        "Financial Model",
        "Q4 Sector Brief",
      ]) {
        await expectDocumentStatus(running.window, name, "ready", { timeout: 90_000 });
      }
    });

    await timer.step(
      "open draft report and check against the 50 filings and workbook",
      async () => {
        await openDocumentFromAll(running.window, "Q4 Sector Brief");
        const checkBtn = running.window.getByTestId("file-check").getByTestId("note-check");
        await expect(checkBtn).toHaveAttribute("data-state", "check");
        await pointAndClick(running.window, checkBtn);
        await expect(checkBtn).toHaveAttribute("data-state", "look", { timeout: 90_000 });
        const card = running.window.getByTestId("file-check-card");
        await expect(card).toBeVisible();
        const marks = running.window.getByTestId("file-check-marks").getByTestId("claim-mark");
        await expect(marks.and(running.window.locator('[data-check="supported"]'))).toHaveCount(2);
        await expect(marks.and(running.window.locator('[data-check="contradicted"]'))).toHaveCount(
          1,
        );
        await expect(marks.and(running.window.locator('[data-check="unsupported"]'))).toHaveCount(
          1,
        );
      },
    );

    await timer.step("restart app in the middle and verify checked draft persists", async () => {
      await running.app.close();
      running = await launchApp(dataDir, launchOpts);
      await setWindowSize(running.app, running.window, 1440, 900);
      await dismissChatSetup(running.window);
      await assertNoBuiltInChatModel(running.window);
      await openDocumentFromAll(running.window, "Q4 Sector Brief");
      const checkBtn = running.window.getByTestId("file-check").getByTestId("note-check");
      await expect(checkBtn).toHaveAttribute("data-state", "look", { timeout: 30_000 });
    });

    await timer.step(
      "follow a checked figure from the draft to its cell in Financial Model",
      async () => {
        const checkBtn = running.window.getByTestId("file-check").getByTestId("note-check");
        const card = running.window.getByTestId("file-check-card");
        if (!(await card.isVisible())) await pointAndClick(running.window, checkBtn);
        await expect(card).toBeVisible();
        const showEvery = card.getByTestId("file-every-result");
        if ((await showEvery.getAttribute("aria-checked")) !== "true") {
          await pointAndClick(running.window, showEvery);
          await expect(showEvery).toHaveAttribute("aria-checked", "true");
        }
        await running.window.keyboard.press("Escape");
        await expect(card).toBeHidden();
        // Open the supported Operating profit mark and click its quote to jump straight to the cell.
        const supportedMarks = running.window
          .getByTestId("file-check-marks")
          .locator('[data-testid="claim-mark"][data-check="supported"]');
        await expect(supportedMarks).toHaveCount(2);
        let openedModel = false;
        for (let i = 0; i < 2; i += 1) {
          await pointAndClick(running.window, supportedMarks.nth(i));
          const claimCard = running.window.getByTestId("claim-card");
          await expect(claimCard).toBeVisible();
          const text = (await claimCard.textContent()) ?? "";
          if (text.includes("Financial Model")) {
            const openQuote = claimCard.getByTestId("claim-open-quote").first();
            await expect(openQuote).toBeVisible();
            await pointAndClick(running.window, openQuote);
            openedModel = true;
            break;
          }
          await running.window.keyboard.press("Escape");
          await expect(claimCard).toBeHidden();
        }
        expect(openedModel, "Expected a supported claim to cite Financial Model").toBe(true);

        const grid = running.window.getByTestId("viewer-grid");
        await expect(grid).toBeVisible({ timeout: 30_000 });
        const highlighted = grid.locator("td[data-quote-highlight]");
        await expect(highlighted.first()).toBeVisible({ timeout: 15_000 });
        await expect(highlighted.filter({ hasText: "17300" }).first()).toBeVisible();
        // Close the side-by-side Financial Model tab so Q4 Sector Brief is the sole open file viewer.
        await pointAndClick(
          running.window,
          running.window.getByRole("button", { name: "Close Financial Model" }),
        );
        await expect(grid).toHaveCount(0);
        await expect(checkBtn).toHaveAttribute("data-state", "look");
      },
    );

    await timer.step(
      "open draft as a Note and save check record (PDF+CSV), Word, and Excel",
      async () => {
        const checkBtn = running.window.getByTestId("file-check").getByTestId("note-check");
        const card = running.window.getByTestId("file-check-card");
        if (!(await card.isVisible())) await pointAndClick(running.window, checkBtn);
        await expect(card).toBeVisible();
        const editAsNote = card
          .locator(".check-card-actions button")
          .filter({ hasText: "Edit as a note" });
        await pointAndClick(running.window, editAsNote);
        const note = frontMind(running.window);
        await expect(note.getByTestId("mind-editor")).toContainText(SUPPORTED_FILING_1, {
          timeout: 30_000,
        });

        // 1. Export check record (PDF + CSV).
        const more = await openExportMore(running.window);
        await pointAndClick(running.window, more.getByTestId("export-check-record"));
        await expect(
          running.window.getByTestId("export-result").getByTestId("export-done"),
        ).toContainText(basename(out), { timeout: 30_000 });

        // 2. Export Note to Word (.docx).
        await exportFromMenu(running.window);
        await expect(running.window.getByTestId("export-result")).toHaveAttribute(
          "data-state",
          "saved",
          { timeout: 30_000 },
        );

        // 3. Open Figure schedule and export Excel (.xlsx).
        const schedule = await openFigureScheduleInUi(running.window);
        await expect(schedule.locator("tbody tr[data-figure-id]").first()).toBeVisible({
          timeout: 20_000,
        });
        await pointAndClick(running.window, schedule.getByTestId("figure-export"));
        await expect(
          running.window.getByTestId("export-result").getByTestId("export-done"),
        ).toContainText(basename(out), { timeout: 30_000 });
      },
    );

    await timer.step("inspect saved PDF, CSV, Word, and Excel files on disk", async () => {
      const files = (await readdir(out)).sort();
      const csvName = files.find((name) => name.endsWith(".csv"));
      const pdfName = files.find((name) => name.endsWith(".pdf"));
      const docxName = files.find((name) => name.endsWith(".docx"));
      const xlsxName = files.find((name) => name.endsWith(".xlsx"));
      expect(csvName, `Expected CSV in ${files.join(", ")}`).toBeTruthy();
      expect(pdfName, `Expected PDF in ${files.join(", ")}`).toBeTruthy();
      expect(docxName, `Expected Word in ${files.join(", ")}`).toBeTruthy();
      expect(xlsxName, `Expected Excel in ${files.join(", ")}`).toBeTruthy();

      // PDF check record.
      const pdfBytes = await readFile(join(out, pdfName as string));
      expect(pdfBytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect(pdfBytes.byteLength).toBeGreaterThan(1000);
      const pdfContent = (await pdfText(pdfBytes)).join("\n");
      expect(pdfContent).toContain("$48.5 million");
      expect(pdfContent).toContain("17300");
      expect(pdfContent).toContain("Supported");
      expect(pdfContent).toContain("Contradicted");
      expect(pdfContent).toContain("Not found");

      // CSV check record.
      const csv = await readFile(join(out, csvName as string), "utf8");
      const rows = parseCsv(csv);
      const headerAt = rows.findIndex((each) => each[0] === "Kind" && each[1] === "Sentence");
      expect(headerAt).toBeGreaterThan(0);
      const sentenceRows = rows.slice(headerAt + 1).filter((each) => each[0] === "Sentence");
      const verdictOf = (fragment: string) =>
        sentenceRows.find((each) => each[1]?.includes(fragment))?.[2];
      expect(verdictOf("$48.5 million")).toBe("Supported");
      expect(verdictOf("17300")).toBe("Supported");
      expect(verdictOf("$19.8 million")).toBe("Contradicted");
      expect(verdictOf("37%")).toBe("Not found");

      // Word file.
      const docx = unzip(await readFile(join(out, docxName as string)));
      expect(part(docx, "word/document.xml")).toContain("Northport Logistics");
      expect(part(docx, "word/comments.xml")).toContain("Contradicted");

      // Excel figure schedule.
      const xlsx = unzip(await readFile(join(out, xlsxName as string)));
      const allSheetXml = [...xlsx.entries()]
        .filter(([name]) => name.startsWith("xl/worksheets/") || name === "xl/sharedStrings.xml")
        .map(([, buf]) => buf.toString("utf8"))
        .join("\n");
      expect(allSheetXml).toContain("48.5");
      expect(allSheetXml).toContain("17300");
    });

    timer.summary();
  } finally {
    await running.app.close();
  }
});
