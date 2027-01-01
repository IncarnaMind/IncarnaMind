import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { settingsPages } from "../../src/renderer/src/settingsPages";
import { docxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import { openAll, openFromAllByKey } from "../all";
import {
  addDocuments,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openMeetingSheet,
  openSettings,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "../app";
import {
  chartableTableBlock,
  pictureBlock,
  plainParagraph,
  rewrittenParagraph,
  seedNote,
} from "../editorActions/fixtures";
import { measureScaling } from "./scalingMeasure";

for (const scale of [1, 1.25, 1.5, 2]) {
  for (const language of ["en", "zh-CN"] as const) {
    test(`display scaling ${scale} ${language}`, async () => {
      test.setTimeout(900_000);
      const info = test.info();
      const data = await createDataFolder();
      const files = await createDataFolder();
      const pdf = join(files, "Harbour.pdf");
      const word = join(files, "Harbour.docx");
      await writeFile(pdf, buildPdf([{ lines: ["The harbour carried 412 passengers in June."] }]));
      await writeFile(word, docxOf([{ text: "The harbour carried 412 passengers in June." }]));
      const { app, window } = await launchApp(data, {
        fakeChat: true,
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
        await openAll(window);
        await capture("all-50");
        const note = await seedNote(window, "Harbour notes", (doc, blocks) => {
          blocks.insert(0, [
            plainParagraph("The harbour carried 412 passengers."),
            chartableTableBlock(),
            pictureBlock("Harbour", "Ferry"),
            rewrittenParagraph(doc, "The old plan.", "The updated plan."),
          ]);
        });
        await openFromAllByKey(window, `mind:${note}`);
        await capture("note-table-picture-change");
        await window.keyboard.press("ControlOrMeta+f");
        await capture("find");
        await window.keyboard.press("Escape");
        for (const page of settingsPages) {
          await openSettings(window, page);
          await capture(`settings-${page}`);
          await closeSettings(window);
        }
        await addDocuments(window, [pdf, word]);
        const control = await recordMeeting(window);
        await expect(control).toHaveAttribute("data-status", "recording");
        await openMeetingSheet(window);
        await capture("meeting-recording");
        await stopMeeting(window);
        await openMeetingSheet(window);
        await capture("meeting-stopped");
      } finally {
        await app.close();
        await Promise.all([data, files].map(removeDataFolder));
      }
    });
  }
}
