/**
 * Whole-task journey 8 (#332) — Engineer's written report (English):
 * Link a folder of engineering files (Word spec, 2-page PDF standard, Excel site readings with
 * hidden sheet & total, Word site notes with photo), search by clause number and reading value,
 * write a structured Note (TOC, headings, hand-typed table, chart caption, calculated figure,
 * Citations to a clause and a workbook cell, footnote, comment), ask own AI to draft a section
 * with partial accept and reject, check with three planted mistakes (wrong unit MPa/kPa, missing
 * reading, wrong clause number), fix from cards and re-check, replace the spec with a newer
 * revision so only the changed-limit sentence asks for re-check, restart the app, export to Word,
 * and verify every element on disk.
 */
import { mkdir, readdir, readFile, realpath, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { part, unzip } from "../tests/helpers/docx";
import { expectDocumentStatus, openFromAll } from "./all";
import {
  checkCard,
  checkChanged,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  launchApp,
  linkFolderFromSidebar,
  nameMind,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  slideSelect,
} from "./app";
import {
  buildSiteNotesDocx,
  buildSiteReadingsXlsx,
  buildSpecificationDocx,
  buildStandardPdf,
  ENGINEER_INITIAL_CHECK_TRUTH,
  ENGINEER_RECHECK_TRUTH,
} from "./engineerFixtures";
import {
  citeAtCaretInUi,
  connectClaudeCodeInUi,
  createStepTimer,
  insertTableInUi,
  openFigureScheduleInUi,
  prepareClaudeCodeShim,
  searchInPalette,
  setOutputFolderInUi,
} from "./journeyHelpers";
import {
  assertNoBuiltInChatModel,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "./ownAiStandIn";

const SPEC_FILE = "Structural Specification Rev A.docx";
const SPEC_NAME = "Structural Specification Rev A";
const STANDARD_NAME = "Bridge Design Standard BDS-204";
const READINGS_NAME = "Site Readings";
const NOTES_NAME = "Site Inspection Notes";

const FOOTNOTE_TEXT = "Field readings were verified with a calibrated digital dial gauge.";
const COMMENT_TEXT = "Confirm crack monitoring interval before handover.";
const REJECTED_DRAFT = "Temporary cofferdam redesign could double construction duration.";

let dataDir: string;
let linkedDir: string;
let out: string;
let home: string;
let bin: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  const root = await realpath(await createDataFolder());
  linkedDir = join(root, "Bridge Pier Site Files");
  await mkdir(linkedDir, { recursive: true });
  out = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const dir of [dataDir, join(linkedDir, ".."), out, home, bin, scenarioDir]) {
    await removeDataFolder(dir);
  }
});

test("Journey 8 — Engineer (English): Linked folder, report with tables/chart/footnote/comment/Citations, partial AI accept/reject, 3 planted mistakes fixed, spec revision re-check, restart, Word export", async () => {
  test.setTimeout(360_000);
  const timer = createStepTimer("engineer");

  const specPath = join(linkedDir, SPEC_FILE);
  await writeFile(specPath, buildSpecificationDocx(450));
  await writeFile(join(linkedDir, `${STANDARD_NAME}.pdf`), buildStandardPdf());
  await writeFile(join(linkedDir, `${READINGS_NAME}.xlsx`), buildSiteReadingsXlsx());
  await writeFile(join(linkedDir, `${NOTES_NAME}.docx`), buildSiteNotesDocx());
  const claude = await prepareClaudeCodeShim(home, bin);

  const launchOpts = {
    home,
    ownAi: claude,
    agentApps: [bin],
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  };

  let running = await timer.step("launch app and configure Settings", async () => {
    const started = await launchApp(dataDir, launchOpts);
    await setWindowSize(started.app, started.window, 1440, 900);
    await dismissChatSetup(started.window);
    await assertNoBuiltInChatModel(started.window);
    await connectClaudeCodeInUi(started.window);
    await setOutputFolderInUi(started.app, started.window, out);
    return started;
  });

  try {
    await timer.step("link folder and search by clause number and reading value", async () => {
      await linkFolderFromSidebar(running.app, running.window, linkedDir);
      for (const name of [SPEC_NAME, STANDARD_NAME, READINGS_NAME, NOTES_NAME]) {
        await expectDocumentStatus(running.window, name, "ready", { timeout: 45_000 });
      }
      await searchInPalette(running.window, "Clause 5.1", SPEC_NAME);
      await searchInPalette(running.window, "44.2", READINGS_NAME);
    });

    await timer.step(
      "write report with TOC, headings, table, chart caption, Citations, footnote, comment, and 3 mistakes",
      async () => {
        const folderLine = running.window.getByTestId("all-folder-line");
        await pointAndClick(
          running.window,
          folderLine.getByRole("button", { name: "New note", exact: true }),
        );
        await nameMind(running.window, "Harbour Crossing Pier Site Report");
        const note = frontMind(running.window);
        const editor = note.getByTestId("mind-editor");
        await pointAndClick(running.window, editor);

        // Table of contents (cross-referencing headings) + real headings.
        await running.window.keyboard.type("/contents");
        await expect(running.window.getByTestId("slash-item-contents")).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await running.window.keyboard.press("Enter");
        await running.window.keyboard.type("# 1. Structural Review");
        await running.window.keyboard.press("Enter");
        await running.window.keyboard.type("## 1.1 Design Limits and Field Readings");
        await running.window.keyboard.press("Enter");

        // Plain-paragraph table caption + hand-typed table of settlement readings, charted underneath.
        await running.window.keyboard.type("Table 1 — Pier Settlement Readings");
        await running.window.keyboard.press("Enter");
        const settlementTable = await insertTableInUi(running.window, editor, [
          "Location",
          "Settlement (mm)",
          "Status",
          "Borehole BH-04",
          "11.4",
          "Pass",
          "Borehole BH-05",
          "12.6",
          "Pass",
        ]);
        await pointAndClick(running.window, settlementTable.locator("td").first());
        await pointAndClick(running.window, settlementTable.locator("td").first(), {
          button: "right",
        });
        await pointAndClick(
          running.window,
          running.window.getByTestId("block-actions").getByTestId("chart.fromTable"),
        );
        await expect(editor.getByTestId("chart")).toHaveCount(1);

        // Move to paragraph below chart and write cited sentences, footnote, and planted mistakes.
        await pointAndClick(running.window, editor.locator(":scope > p").last());
        await running.window.keyboard.insertText(
          "Thermal expansion coefficient for structural steel is 12 microstrain per degree Celsius.",
        );
        await citeAtCaretInUi(running.window, "Section 8.1", STANDARD_NAME);
        await running.window.keyboard.press("Enter");

        await running.window.keyboard.insertText(
          "Core C-12 tested at 44.2 MPa compressive strength on 2026-09-18.",
        );
        await citeAtCaretInUi(running.window, "44.2", READINGS_NAME);
        await running.window.keyboard.press("Enter");

        await running.window.keyboard.insertText(
          "Combined pier settlement across BH-04 and BH-05 totals 24.0 mm.",
        );
        await running.window.keyboard.type(" /footnote");
        await expect(running.window.getByTestId("slash-item-footnote")).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await running.window.keyboard.press("Enter");
        await expect(running.window.getByTestId("footnote-popover")).toBeVisible();
        await running.window.keyboard.insertText(FOOTNOTE_TEXT);
        await running.window.keyboard.press("Enter");
        await expect(running.window.getByTestId("footnote-popover")).toHaveCount(0);
        await running.window.keyboard.press("Enter");

        for (const line of [
          "Pier 2 north face showed hairline shrinkage cracks under 0.2 mm width during the September 18 inspection.",
          "Allowable bearing pressure on weathered granite shall not exceed 450 MPa.",
          "Borehole BH-09 recorded groundwater drawdown of 88.5 mm on October 3.",
          "Under Section 8.1, riprap armour thickness around river piers shall be at least 900 mm.",
        ]) {
          await running.window.keyboard.insertText(line);
          await running.window.keyboard.press("Enter");
        }

        // Comment on words in the inspection sentence.
        const crackPara = editor
          .locator(":scope > p")
          .filter({ hasText: "hairline shrinkage cracks" })
          .first();
        await slideSelect(running.window, crackPara, "hairline shrinkage cracks");
        await pointAndClick(running.window, running.window.getByTestId("selection-comment"));
        await expect(running.window.locator(".comment-field").first()).toBeFocused();
        await running.window.keyboard.insertText(COMMENT_TEXT);
        await pointAndClick(running.window, running.window.getByTestId("comment-save"));
        await expect(editor.locator(".comment-mark")).toHaveText("hairline shrinkage cracks");
      },
    );

    await timer.step(
      "ask Claude Code to draft Section 2, accept one part and reject the other",
      async () => {
        const note = frontMind(running.window);
        const editor = note.getByTestId("mind-editor");
        await pointAndClick(running.window, editor.locator(":scope > p").last());
        await running.window.keyboard.type("## 2. Load Factor Summary");

        await writeOwnAiScenario(scenarioDir, {
          mode: "propose-existing",
          separateCalls: true,
          changes: [
            {
              paragraph: "¶end+",
              text: "| Load Case | Factor |\n| --- | --- |\n| Dead load | 1.35 |\n| Wind load | 1.40 |\n\nWind load factor under Clause 8.2.3 is 1.40.",
            },
            {
              paragraph: "¶end+",
              text: REJECTED_DRAFT,
            },
          ],
        });

        const sectionHeading = editor
          .locator(":scope > h2")
          .filter({ hasText: "Load Factor Summary" })
          .first();
        await slideSelect(running.window, sectionHeading, "Summary");
        const askInput = running.window.getByTestId("note-ask-input");
        await pointAndClick(running.window, askInput);
        await running.window.keyboard.insertText(
          "Draft Section 2 with a load factor table from BDS-204.",
        );
        await running.window.keyboard.press("Enter");
        await expect(running.window.getByTestId("note-ask-pill")).toHaveAttribute(
          "data-state",
          "landed",
          { timeout: 60_000 },
        );

        // Accept the load factor table + sentence, reject the speculative cofferdam paragraph.
        const keepProposal = editor
          .locator(".proposal-node--insert")
          .filter({ hasText: "Wind load factor" })
          .first();
        await expect(keepProposal).toBeVisible({ timeout: 20_000 });
        await pointAndClick(running.window, keepProposal);
        await pointAndClick(
          running.window,
          running.window.getByTestId("change-bar").getByTestId("change-accept"),
        );

        const dropProposal = editor
          .locator(".proposal-node--insert")
          .filter({ hasText: REJECTED_DRAFT })
          .first();
        await expect(dropProposal).toBeVisible({ timeout: 20_000 });
        await pointAndClick(running.window, dropProposal);
        await pointAndClick(
          running.window,
          running.window.getByTestId("change-bar").getByTestId("change-reject"),
        );

        await expect(editor).toContainText("Wind load factor under Clause 8.2.3 is 1.40.");
        await expect(editor).not.toContainText(REJECTED_DRAFT);
        await expect(editor.locator('table:not([data-testid="chart-table"])')).toHaveCount(2);
        await expect(running.window.getByTestId("note-ask-pill")).toHaveCount(0);
      },
    );

    await timer.step(
      "check Note, verify 3 planted mistakes caught and right lines clean",
      async () => {
        const note = frontMind(running.window);
        await writeOwnAiCheckConfig(scenarioDir, { truth: ENGINEER_INITIAL_CHECK_TRUTH });

        const checkBtn = noteCheck(running.window);
        await expect(checkBtn).toHaveAttribute("data-state", "check");
        await pointAndClick(running.window, checkBtn);
        await expect(checkBtn).toHaveAttribute("data-state", "look", { timeout: 90_000 });
        await expect(
          note.locator('[data-testid="claim-mark"][data-check="contradicted"]'),
        ).toHaveCount(2, { timeout: 20_000 });
        await expect(
          note.locator('[data-testid="claim-mark"][data-check="unsupported"]'),
        ).toHaveCount(1, { timeout: 20_000 });
      },
    );

    await timer.step(
      "fix all three mistakes from their cards, re-check, and add Citations",
      async () => {
        const note = frontMind(running.window);
        const editor = note.getByTestId("mind-editor");
        for (let i = 0; i < 2; i += 1) {
          const mark = note
            .locator('[data-testid="claim-mark"][data-check="contradicted"]')
            .first();
          await pointAndClick(running.window, mark);
          const card = running.window.getByTestId("claim-card");
          await expect(card).toBeVisible();
          await pointAndClick(running.window, card.getByTestId("claim-accept-change"));
          await expect(card).toBeHidden();
        }
        await expect(editor).toContainText("450 kPa");
        await expect(editor).toContainText("Under Section 9.4, riprap armour");

        // Inspect the unsupported BH-09 card, then replace it with a real reading from the workbook.
        const unsup = note.locator('[data-testid="claim-mark"][data-check="unsupported"]').first();
        await pointAndClick(running.window, unsup);
        const card = running.window.getByTestId("claim-card");
        await expect(card).toContainText("BH-09");
        await running.window.keyboard.press("Escape");
        await expect(card).toBeHidden();
        const badPara = editor.locator(":scope > p").filter({ hasText: "BH-09" }).first();
        await slideSelect(
          running.window,
          badPara,
          "Borehole BH-09 recorded groundwater drawdown of 88.5 mm on October 3.",
        );
        await running.window.keyboard.insertText(
          "Borehole BH-04 recorded pier settlement of 11.4 mm on 2026-09-14.",
        );

        await writeOwnAiCheckConfig(scenarioDir, { truth: ENGINEER_RECHECK_TRUTH });

        const checkBtn = noteCheck(running.window);
        await checkChanged(running.window);
        // The workbook's hidden sheet never puts a warning on the Check button; once all
        // checked sentences pass with zero contradicted or unsupported marks, the button settles
        // to "checked" (neutral while citations wait, green once Add all inserts them).
        await expect(checkBtn).toHaveAttribute("data-state", "checked", { timeout: 90_000 });
        await expect(
          note.locator('[data-testid="claim-mark"][data-check="contradicted"]'),
        ).toHaveCount(0);
        await expect(
          note.locator('[data-testid="claim-mark"][data-check="unsupported"]'),
        ).toHaveCount(0);
        const panel = await checkCard(running.window);
        const addAll = panel.getByTestId("found-passages-add");
        await expect(addAll).toBeVisible({ timeout: 20_000 });
        await pointAndClick(running.window, addAll);
        await expect(panel.getByTestId("health-notYetCited")).toHaveCount(0, { timeout: 15_000 });
        await running.window.keyboard.press("Escape");
        await expect(checkBtn).toHaveAttribute("data-tone", "success", { timeout: 15_000 });

        // Confirm the calculated total 24.0 appears as Supported in the Figure schedule.
        const schedule = await openFigureScheduleInUi(running.window);
        const totalRow = schedule
          .locator("tbody tr[data-figure-id]")
          .filter({ hasText: "24.0" })
          .first();
        await expect(totalRow).toContainText("Supported", { timeout: 20_000 });
        await pointAndClick(
          running.window,
          running.window
            .getByTestId("mind-tab")
            .filter({ hasText: "Harbour Crossing Pier Site Report" })
            .first(),
        );
      },
    );

    await timer.step(
      "replace specification with Rev B so only the changed-limit sentence asks for re-check",
      async () => {
        await writeFile(specPath, buildSpecificationDocx(380));
        const later = new Date(Date.now() + 5_000);
        await utimes(specPath, later, later);
        const note = frontMind(running.window);
        const recheck = note.locator('[data-testid="claim-mark"][data-check="needs-recheck"]');
        await expect(recheck).toHaveCount(1, { timeout: 30_000 });
        await expect(
          note.locator('[data-testid="claim-mark"][data-check="contradicted"]'),
        ).toHaveCount(0);
        await expect(
          note.locator('[data-testid="claim-mark"][data-check="unsupported"]'),
        ).toHaveCount(0);
      },
    );

    await timer.step(
      "restart app and verify report, comment, footnote, and re-check mark persist",
      async () => {
        await running.app.close();
        running = await launchApp(dataDir, launchOpts);
        await setWindowSize(running.app, running.window, 1440, 900);
        await dismissChatSetup(running.window);
        await assertNoBuiltInChatModel(running.window);
        if ((await frontMind(running.window).count()) === 0) {
          await openFromAll(running.window, "Harbour Crossing Pier Site Report");
        }
        const note = frontMind(running.window);
        const editor = note.getByTestId("mind-editor");
        await expect(editor).toContainText("24.0 mm", { timeout: 30_000 });
        await expect(editor.locator('table:not([data-testid="chart-table"])')).toHaveCount(2);
        await expect(editor.getByTestId("chart")).toHaveCount(1);
        await expect(editor.locator(".comment-mark")).toHaveText("hairline shrinkage cracks");
        await expect(
          note.locator('[data-testid="claim-mark"][data-check="needs-recheck"]'),
        ).toHaveCount(1, { timeout: 20_000 });
      },
    );

    await timer.step(
      "export to Word and verify headings, tables, figure, caption, footnote, Citations, and comment on disk",
      async () => {
        await exportFromMenu(running.window, "docx");
        const result = running.window.getByTestId("export-result");
        await expect(result).toHaveAttribute("data-state", "saved", { timeout: 30_000 });
        // Own comments stay out of Word by default (#328); include them through the Saved line.
        await expect(result.getByTestId("export-my-comments-include")).toBeVisible();
        await pointAndClick(running.window, result.getByTestId("export-my-comments-include"));
        await expect(result.getByTestId("export-my-comments")).toHaveText("with 1 comment", {
          timeout: 15_000,
        });
        const files = (await readdir(out)).sort();
        const docxName = files.find((name) => name.endsWith(".docx"));
        expect(docxName, `Expected Word file in ${files.join(", ")}`).toBeTruthy();

        const docx = unzip(await readFile(join(out, docxName as string)));
        const docXml = part(docx, "word/document.xml");
        const docText = docXml.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&");
        const footnotesXml = part(docx, "word/footnotes.xml");
        const commentsXml = part(docx, "word/comments.xml");

        // Headings as real Word headings.
        expect(docXml).toContain('<w:pStyle w:val="Heading1"/>');
        expect(docXml).toContain('<w:pStyle w:val="Heading2"/>');
        expect(docText).toContain("1. Structural Review");
        // Both tables (hand-typed settlement table + AI-drafted load factor table).
        expect((docXml.match(/<w:tbl\b/g) ?? []).length).toBeGreaterThanOrEqual(2);
        expect(docText).toContain("BH-04");
        expect(docText).toContain("Dead load");
        // Calculated figure value and caption.
        expect(docText).toContain("24.0 mm");
        expect(docXml).toContain('<w:pStyle w:val="Caption"/>');
        expect(docText).toContain("Table 1 — Pier Settlement Readings");
        // Footnote and Citations in word/footnotes.xml (Add all inserts the footnote's Citation before its period, cleanly separated in parentheses).
        const footnotesText = footnotesXml.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&");
        expect(footnotesText).toContain(`${FOOTNOTE_TEXT.replace(/\.$/, "")} (${NOTES_NAME}`);
        expect(footnotesText).toContain(SPEC_NAME);
        expect(footnotesText).toContain(STANDARD_NAME);
        expect(footnotesText).toContain(READINGS_NAME);
        expect(footnotesText).toContain(NOTES_NAME);
        // Comment on its words in word/comments.xml and anchored in word/document.xml.
        expect(docXml).toContain("<w:commentRangeStart");
        expect(commentsXml).toContain(COMMENT_TEXT);
      },
    );

    timer.summary();
  } finally {
    await running.app.close();
  }
});
