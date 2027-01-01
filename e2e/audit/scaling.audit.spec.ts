import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { settingsPages } from "../../src/renderer/src/settingsPages";
import { translate } from "../../src/shared/i18n";
import { docxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import { allItems, openAll, openAllItemMenu, openDocumentFromAll, openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  openDocumentAt,
  openExportOptions,
  openMeetingSheet,
  openSettings,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
  writeNote,
} from "../app";
import {
  chartableTableBlock,
  pictureBlock,
  plainParagraph,
  rewrittenParagraph,
  seedNote,
} from "../editorActions/fixtures";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "../ownAiStandIn";
import { installProgram, programAt } from "../program";
import { measureScaling } from "./scalingMeasure";

let folders: string[] = [];
test.afterEach(async () => {
  await Promise.all(folders.map(removeDataFolder));
  folders = [];
});

for (const scale of [1, 1.25, 1.5, 2]) {
  for (const language of ["en", "zh-CN"] as const) {
    test(`display scaling ${scale} ${language}`, async () => {
      test.setTimeout(900_000);
      const info = test.info();
      const data = await createDataFolder();
      const files = await createDataFolder();
      const bin = await createDataFolder();
      const home = await createDataFolder();
      folders.push(data, files, bin, home);
      await installProgram(
        programAt(bin, "claude"),
        join(process.cwd(), "e2e/fixtures/fakeClaudeCode.mjs"),
      );
      const pdf = join(files, "Harbour PDF.pdf");
      const word = join(files, "Harbour Word.docx");
      await writeFile(pdf, buildPdf([{ lines: ["The harbour carried 412 passengers in June."] }]));
      await writeFile(word, docxOf([{ text: "The harbour carried 412 passengers in June." }]));
      const { app, window } = await launchApp(data, {
        fakeChat: true,
        home,
        ownAi: programAt(bin, "claude"),
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
        switches: [`--force-device-scale-factor=${scale}`],
      });
      try {
        await setWindowSize(app, window, 1280, 800);
        await dismissChatSetup(window);
        await setLanguage(window, language);
        const capture = (name: string) => measureScaling(app, window, info, name, scale, language);
        await capture("home");
        await window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          for (let index = 0; index < 50; index++) {
            const note = await core.createMind({ title: `Harbour record ${index + 1}` });
            await core.closeMind(note.id);
          }
        });
        await expect
          .poll(() =>
            window.evaluate(
              async () =>
                (
                  await (
                    globalThis as unknown as { incarnamind: CoreBridge }
                  ).incarnamind.listMinds()
                ).length,
            ),
          )
          .toBeGreaterThanOrEqual(50);
        await openAll(window);
        await capture("all-50");
        const lastItem = allItems(window).last();
        await lastItem.scrollIntoViewIfNeeded();
        const menu = await openAllItemMenu(window, lastItem);
        await capture("lower-right-menu");
        await window.keyboard.press("Escape");
        await expect(menu).toBeHidden();
        const note = await seedNote(window, "Harbour notes", (doc, blocks) => {
          blocks.insert(0, [
            plainParagraph("The harbour carried 412 passengers."),
            chartableTableBlock(),
            pictureBlock("Harbour", "Ferry"),
            rewrittenParagraph(doc, "The old plan.", "The updated plan."),
          ]);
        });
        await openFromAllByKey(window, `mind:${note}`);
        await window.getByTestId("mind-editor").first().click();
        await capture("note-table-picture-change");
        await openExportOptions(window);
        await expect(window.getByTestId("export-dialog")).toBeVisible();
        await capture("export-dialog");
        await window.keyboard.press("Escape");
        await expect(window.getByTestId("export-dialog")).toBeHidden();
        await window.keyboard.press("ControlOrMeta+f");
        await capture("find");
        await window.keyboard.press("Escape");
        for (const page of settingsPages) {
          await openSettings(window, page);
          await capture(`settings-${page}`);
          await closeSettings(window);
        }
        await addDocuments(window, [pdf, word]);
        for (const [name, file] of [
          ["pdf-beside-note", "Harbour PDF"],
          ["word-beside-note", "Harbour Word"],
        ] as const) {
          const id = await documentIdOf(window, file);
          await openDocumentAt(window, { documentId: id });
          await expect(window.getByTestId("viewer")).toBeVisible();
          await capture(name);
        }
        await acceptPlainTextKeys(window);
        const folderId = await window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
          await core.setAgentsEnabled(true);
          await core.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [folder.id],
            propose: true,
          });
          return folder.id;
        });
        const askNote = await writeNote(
          window,
          "Ferry plans",
          [{ text: "The ferry is late most days." }],
          { folderId },
        );
        await openFromAllByKey(window, `mind:${askNote}`);
        await writeFile(join(bin, "mode"), "ask-twenty");
        const group = window.locator('[data-testid="tab-group"][data-focused]');
        await group.getByTestId("note-ask-input").click();
        await window.keyboard.type("Check the ferry plans");
        await window.keyboard.press("Enter");
        const card = window.getByTestId("own-ask-card").filter({ visible: true });
        await expect(card).toBeVisible({ timeout: 30_000 });
        await capture("note-conversation-ask");
        await card.getByTestId("own-ask-deny").click();
        const control = await recordMeeting(window);
        await expect(control).toHaveAttribute("data-status", "recording");
        await openMeetingSheet(window);
        await capture("meeting-recording");
        await stopMeeting(window);
        await openMeetingSheet(window);
        await capture("meeting-stopped");
      } finally {
        await app.close();
      }
      const checkedData = await createDataFolder();
      const checkedBin = await createDataFolder();
      const scenario = await createDataFolder();
      folders.push(checkedData, checkedBin, scenario);
      const report = join(files, "Checked report.docx");
      await writeFile(
        report,
        docxOf([{ text: "The harbour carried 412 passengers and 300 cars." }]),
      );
      await writeOwnAiCheckConfig(scenario, {
        truth: [
          {
            match: "412",
            verdict: "partly supported",
            sourceQuote: "The harbour carried 412 passengers in June.",
            explanation: "The source gives the passenger count, but not the number of cars.",
          },
        ],
      });
      const checked = await launchApp(checkedData, {
        ownAi: await installOwnAiDriverShim(checkedBin),
        switches: [`--force-device-scale-factor=${scale}`],
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
      });
      try {
        await dismissChatSetup(checked.window);
        await setWindowSize(checked.app, checked.window, 1280, 800);
        await setLanguage(checked.window, language);
        await connectOwnAiStandIn(checked.window);
        await addDocuments(checked.window, [report, pdf]);
        await openDocumentFromAll(checked.window, "Checked report");
        const check = checked.window.getByTestId("file-check").getByTestId("note-check");
        await check.click();
        await expect(check).toHaveAttribute("data-state", "look", { timeout: 60_000 });
        const fileCard = checked.window.getByTestId("file-check-card");
        if (await fileCard.isVisible()) await checked.window.keyboard.press("Escape");
        const mark = checked.window
          .locator('[data-testid="claim-mark"][data-check="unsupported"]')
          .first();
        await expect(mark).toBeVisible({ timeout: 30_000 });
        await mark.click();
        const claimCard = checked.window.getByTestId("claim-card");
        await expect(claimCard).toBeVisible();
        await expect(claimCard.getByTestId("claim-badge")).toHaveText(
          translate(language, "claim.state.partly-supported"),
        );
        await measureScaling(
          checked.app,
          checked.window,
          info,
          "checked-file-partly-supported",
          scale,
          language,
        );
      } finally {
        await checked.app.close();
      }
    });
  }
}
