import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { unzip } from "../tests/helpers/docx";
import { NUMBERING, paragraph, run, table, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * Edit as a note (#4956): from a checked Word file's card, its sentences and their results open as
 * a Note, where a correction is accepted, a sentence kept, and the file written again with the
 * edits tracked. The scripted stand-in for Claude Code checks; no model, no key.
 */

const TRIPS = "The ferry carried 412,000 passengers in 2025.";
const COST = "Dredging took 42% of annual capital spend.";
const VANS = "Every freight van uses the north ramp.";
const SOURCE = `# Harbour facts\n\nThe ferry carried 214,000 passengers in 2025.\n\n${COST}\n\nMost freight vans use the south ramp.\n`;

const reportWith = (...more: string[]) =>
  wordFile({
    numbering: NUMBERING,
    body: [
      paragraph("Harbour report", { style: "Heading1" }),
      paragraph(`${run(TRIPS)}${run(` ${COST}`)}`),
      paragraph(VANS),
      paragraph("Moorings", { numId: 1 }),
      table([
        ["Quarter", "Trips"],
        ["Spring", "120"],
      ]),
      ...more,
    ].join(""),
  });
const REPORT = reportWith();

let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, ownBin, scenarioDir]) await removeDataFolder(folder);
});

const notesNamed = (window: Page, title: string) =>
  window.evaluate(async (wanted) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listMinds()).filter((mind) => mind.title === wanted).length;
  }, title);

for (const language of ["en", "zh-CN"] as const) {
  // protects=the card of a checked Word file opens the file as a Note with the file's own count, and pressed again the same Note; there a correction is accepted, the other results stay, and Export writes the file with only that edit tracked (#4956); fails_when=the action is missing, a second Note is made, a result is lost or asked again, or the exported file loses what nobody edited
  test(`a checked Word file is edited as a Note with its results, and written back (${language})`, async () => {
    test.setTimeout(180_000);
    const log = join(scenarioDir, "log.jsonl");
    await writeOwnAiCheckConfig(scenarioDir, {
      logFile: log,
      truth: [
        {
          match: "ferry carried",
          verdict: "contradicted",
          sourceQuote: "214,000 passengers",
          change: { replace: "412,000", with: "214,000" },
        },
        { match: "Dredging", verdict: "supported", sourceQuote: "42%" },
        {
          match: "freight van",
          verdict: "contradicted",
          sourceQuote: "Most freight vans use the south ramp",
        },
        { match: "", verdict: "nothing to check" },
      ],
    });
    await writeFile(join(sources, "Harbour facts.md"), SOURCE);
    await writeFile(join(sources, "Harbour report.docx"), REPORT);
    const output = join(sources, "Exports");
    await mkdir(output);
    const claude = await installOwnAiDriverShim(ownBin);
    const { app, window } = await launchApp(dataDir, {
      ownAi: claude,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await window.evaluate(async (path) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.setOutputLocation(path);
      }, output);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [
        join(sources, "Harbour facts.md"),
        join(sources, "Harbour report.docx"),
      ]);
      await openDocumentFromAll(window, "Harbour report");
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, button);
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 30_000 });
      const count = (await button.getAttribute("title")) ?? "";
      expect(count).toContain("2");
      const openCard = async () => {
        const card = window.getByTestId("file-check-card");
        if (!(await card.isVisible())) await pointAndClick(window, button);
        await expect(card).toBeVisible();
        return card;
      };
      const actions = (await openCard()).locator(".check-card-actions button");
      await expect(actions).toHaveText([
        translate(language, "agents.ask.corrections", { agent: "Claude Code" }),
        translate(language, "corrections.copy"),
        translate(language, "checks.file.editAsNote"),
        translate(language, "claim.checkAgain"),
      ]);
      const editAsNote = (await openCard()).getByRole("button", {
        name: translate(language, "checks.file.editAsNote"),
      });

      // Saved over since it was checked, the file isn't opened as a Note with old results: the card
      // says so and checks the new version. The pointer rests on the action before the save: once the
      // app has read the new version by itself, the card offers something else there.
      await editAsNote.hover();
      await writeFile(join(sources, "Harbour report.docx"), reportWith(paragraph("Signed.")));
      await window.mouse.down();
      await window.mouse.up();
      const asked = (await readFile(log, "utf8")).length;
      await pointAndClick(window, window.getByTestId("file-check-new-version"));
      await expect
        .poll(async () => (await readFile(log, "utf8")).length, { timeout: 30_000 })
        .toBeGreaterThan(asked);
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 30_000 });
      expect(await notesNamed(window, "Harbour report")).toBe(0);
      const runs = (await readFile(log, "utf8")).length;
      await openCard();
      await pointAndClick(window, editAsNote);

      const note = frontMind(window);
      await expect(note.getByTestId("mind-editor")).toContainText(TRIPS);
      await expect(noteCheck(window)).toHaveAttribute("title", count);
      expect((await readFile(log, "utf8")).length).toBe(runs);

      await openDocumentFromAll(window, "Harbour report");
      await runCommandNamed(window, "check.editAsNote", "checks.file.editAsNote");
      await expect(note.getByTestId("mind-editor")).toContainText(TRIPS);
      expect(await notesNamed(window, "Harbour report")).toBe(1);

      const marks = note.locator('[data-testid="claim-mark"][data-check="contradicted"]');
      await expect(marks).toHaveCount(2);
      await pointAndClick(window, marks.first());
      const card = window.getByTestId("claim-card");
      await pointAndClick(window, card.getByTestId("claim-accept-change"));
      await expect(note.getByTestId("mind-editor")).toContainText("carried 214,000 passengers");
      await window.keyboard.press("Escape");
      await expect(marks).toHaveCount(1);

      await exportFromMenu(window);
      await expect(window.getByTestId("export-result").getByTestId("export-done")).toBeVisible();
      const written =
        unzip(await readFile(join(output, "Harbour report.docx")))
          .get("word/document.xml")
          ?.toString("utf8") ?? "";
      expect(written).toMatch(/<w:del [^>]*>(?:(?!<\/w:del>).)*412,000/s);
      expect(written).toMatch(/<w:ins [^>]*>(?:(?!<\/w:ins>).)*214,000/s);
      expect(written).toContain(COST);
      expect(written).toContain(VANS);
      expect(written.match(/<w:del /g)).toHaveLength(1);
      await expect(
        note.locator('[data-testid="claim-mark"][data-check="needs-recheck"]'),
      ).toHaveCount(1);
      await expect(marks).toHaveCount(1);
    } finally {
      await app.close();
    }
  });
}
