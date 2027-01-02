import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * Items 2 and 3:
 * - On a checked Word file's sentence card, under "Suggested change", one button ("Edit as a note")
 *   opens the Note at that same sentence with its card open so Accept change is the next press.
 * - On a PDF (which cannot become a note), no Edit as a note button shows.
 * - Edit as a note replaces the file's tab in place (from the sentence card, the file check card,
 *   and ⌘K); the file stays in All, and a second press opens the Note already made.
 */

const TRIPS = "The ferry carried 412,000 passengers in 2025.";
const VANS = "Every freight van uses the north ramp.";
const TRIPS_OK = "The ferry carried 214,000 passengers in 2025.";
const VANS_OK = "Most freight vans use the south ramp.";
const SOURCE = `# Harbour facts\n\n${TRIPS_OK}\n\n${VANS_OK}\n`;

const REPORT = wordFile({
  body: [
    paragraph("Harbour report", { style: "Heading1" }),
    paragraph(TRIPS),
    paragraph(VANS),
  ].join(""),
});
const CLEAN_REPORT = wordFile({
  body: [
    paragraph("Harbour summary", { style: "Heading1" }),
    paragraph(TRIPS_OK),
    paragraph(VANS_OK),
  ].join(""),
});
const BRIEF_PDF = buildPdf([{ lines: ["Harbour brief", TRIPS] }]);

const KEEP_ARTIFACTS = process.env.INCARNAMIND_KEEP_ARTIFACTS === "1";
async function snapCard(window: Page, name: string) {
  if (!KEEP_ARTIFACTS) return;
  await motionSettled(window);
  await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

let dataDir: string;
let sources: string;
let bin: string;
let scenario: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  scenario = await createDataFolder();
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, bin, scenario]) await removeDataFolder(folder);
});

const notesNamed = (window: Page, title: string) =>
  window.evaluate(async (wanted) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listMinds()).filter((mind) => mind.title === wanted).length;
  }, title);

const tabsNamed = (window: Page, title: string) =>
  window.getByRole("tab", { name: title, exact: true });

for (const language of ["en", "zh-CN"] as const) {
  test(`sentence card Edit as a note opens the Note in the file tab at that sentence, and PDF shows no Edit as a note (${language})`, async () => {
    test.setTimeout(180_000);
    await writeFile(join(sources, "Harbour facts.md"), SOURCE);
    await writeFile(join(sources, "Harbour report.docx"), REPORT);
    await writeFile(join(sources, "Harbour summary.docx"), CLEAN_REPORT);
    await writeFile(join(sources, "Harbour brief.pdf"), BRIEF_PDF);
    await writeOwnAiCheckConfig(scenario, {
      truth: [
        {
          match: "412,000",
          verdict: "contradicted",
          sourceQuote: "214,000 passengers",
          change: { replace: "412,000", with: "214,000" },
        },
        {
          match: "north ramp",
          verdict: "contradicted",
          sourceQuote: "Most freight vans use the south ramp",
          change: { replace: "north ramp", with: "south ramp" },
        },
        {
          match: "214,000",
          verdict: "supported",
          sourceQuote: "214,000 passengers",
        },
        {
          match: "south ramp",
          verdict: "supported",
          sourceQuote: "Most freight vans use the south ramp",
        },
        { match: "", verdict: "nothing to check" },
      ],
    });

    const shim = await installOwnAiDriverShim(bin);
    const { app, window } = await launchApp(dataDir, {
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [
        join(sources, "Harbour facts.md"),
        join(sources, "Harbour report.docx"),
        join(sources, "Harbour summary.docx"),
        join(sources, "Harbour brief.pdf"),
      ]);

      // 1. PDF sentence card shows Suggested change, NO Edit as a note, NO Accept/Keep.
      await openDocumentFromAll(window, "Harbour brief");
      const pdfCheck = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, pdfCheck);
      await expect(pdfCheck).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await window.keyboard.press("Escape");
      const pdfMarks = window
        .getByTestId("file-check-marks")
        .locator('[data-testid="claim-mark"][data-check="contradicted"]');
      await expect(pdfMarks).toHaveCount(1, { timeout: 15_000 });
      await pointAndClick(window, pdfMarks.first());
      const pdfCard = window.getByTestId("claim-card");
      await expect(pdfCard.getByTestId("claim-change")).toBeVisible();
      await expect(pdfCard.getByTestId("claim-edit-as-note")).toHaveCount(0);
      await expect(pdfCard.getByTestId("claim-accept-change")).toHaveCount(0);
      await expect(pdfCard.getByTestId("claim-keep")).toHaveCount(0);
      await window.keyboard.press("Escape");

      // 2. Word file sentence card: Edit as a note under Suggested change, no Accept/Keep.
      await openDocumentFromAll(window, "Harbour report");
      const wordCheck = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, wordCheck);
      await expect(wordCheck).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await window.keyboard.press("Escape");
      const fileMarks = window
        .getByTestId("file-check-marks")
        .locator('[data-testid="claim-mark"][data-check="contradicted"]');
      await expect(fileMarks).toHaveCount(2, { timeout: 15_000 });
      await pointAndClick(window, fileMarks.first());

      const fileSentenceCard = window.getByTestId("claim-card");
      await expect(fileSentenceCard.getByTestId("claim-change")).toBeVisible();
      await expect(fileSentenceCard.getByTestId("claim-accept-change")).toHaveCount(0);
      await expect(fileSentenceCard.getByTestId("claim-keep")).toHaveCount(0);
      const editBtn = fileSentenceCard.getByTestId("claim-edit-as-note");
      await expect(editBtn).toHaveText(translate(language, "checks.file.editAsNote"));

      // Pressing Edit as a note replaces the Word tab in place and opens the Note at that sentence
      // with its card open and Accept change ready.
      await pointAndClick(window, editBtn);
      const note = frontMind(window);
      await expect(note.getByTestId("mind-editor")).toContainText(TRIPS, { timeout: 20_000 });
      await expect(tabsNamed(window, "Harbour report")).toHaveCount(1);
      await expect(tabsNamed(window, "Harbour report")).toHaveAttribute("data-kind", "mind");
      const noteCard = window.getByTestId("claim-card");
      await expect(noteCard).toBeVisible({ timeout: 15_000 });
      await expect(noteCard.getByTestId("claim-change")).toContainText("214,000");
      const acceptBtn = noteCard.getByTestId("claim-accept-change");
      await expect(acceptBtn).toBeVisible();
      await pointAndClick(window, acceptBtn);
      await expect(note.getByTestId("mind-editor")).toContainText("214,000 passengers");
      expect(await notesNamed(window, "Harbour report")).toBe(1);

      // Reopen closed tab (⇧⌘T / Ctrl+Shift+T) brings the replaced Word file tab back beside the Note.
      await window.keyboard.press("ControlOrMeta+Shift+t");
      await expect(tabsNamed(window, "Harbour report")).toHaveCount(2, { timeout: 10_000 });
      await expect(tabsNamed(window, "Harbour report").first()).toHaveAttribute(
        "data-kind",
        "document",
      );

      // 3. Second press from the file's second sentence opens the SAME Note at that second sentence
      // and replaces the file tab (no duplicate tab).
      await openDocumentFromAll(window, "Harbour report");
      await expect(fileMarks).toHaveCount(2, { timeout: 15_000 });
      await pointAndClick(window, fileMarks.last());
      await pointAndClick(
        window,
        window.getByTestId("claim-card").getByTestId("claim-edit-as-note"),
      );
      await expect(tabsNamed(window, "Harbour report")).toHaveCount(1);
      await expect(tabsNamed(window, "Harbour report")).toHaveAttribute("data-kind", "mind");
      await expect(window.getByTestId("claim-card").getByTestId("claim-change")).toContainText(
        "south ramp",
        { timeout: 15_000 },
      );
      expect(await notesNamed(window, "Harbour report")).toBe(1);
      await window.keyboard.press("Escape");

      // 4. From the file check card: also replaces the file tab in place.
      await openDocumentFromAll(window, "Harbour report");
      await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check"));
      const wrongCard = window.getByTestId("file-check-card");
      await expect(wrongCard).toBeVisible();
      await snapCard(window, `file-card-wrong-figures-${language}`);
      await pointAndClick(window, window.getByTestId("file-check-edit-as-note"));
      await expect(tabsNamed(window, "Harbour report")).toHaveCount(1);
      await expect(tabsNamed(window, "Harbour report")).toHaveAttribute("data-kind", "mind");

      // 5. From ⌘K: also replaces the file tab in place, and the file stays in All.
      await openDocumentFromAll(window, "Harbour report");
      await runCommandNamed(window, "check.editAsNote", "checks.file.editAsNote");
      await expect(tabsNamed(window, "Harbour report")).toHaveCount(1);
      await expect(tabsNamed(window, "Harbour report")).toHaveAttribute("data-kind", "mind");
      expect(await notesNamed(window, "Harbour report")).toBe(1);
      await window.getByTestId("sidebar-all").click();
      await expect(window.getByTestId("all-page")).toContainText("Harbour report");

      // 6. All-found Word file card: Edit as a note sits beside Check again in one actions row.
      await openDocumentFromAll(window, "Harbour summary");
      const cleanCheck = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, cleanCheck);
      await expect(cleanCheck).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
      const cleanCard = window.getByTestId("file-check-card");
      if (!(await cleanCard.isVisible())) await pointAndClick(window, cleanCheck);
      await expect(cleanCard).toBeVisible();
      await expect(cleanCard.locator(".check-card-actions button")).toHaveText([
        translate(language, "checks.file.editAsNote"),
        translate(language, "claim.checkAgain"),
      ]);
      await snapCard(window, `file-card-all-found-${language}`);
    } finally {
      await app.close();
    }
  });
}
