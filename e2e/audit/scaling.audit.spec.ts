import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { settingsPages } from "../../src/renderer/src/settingsPages";
import { translate } from "../../src/shared/i18n";
import { docxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import {
  allItems,
  openAll,
  openAllItemMenu,
  openDocumentFromAll,
  openFromAllByKey,
  searchAll,
} from "../all";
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
import { measureScaling, sizeAuditWindow } from "./scalingMeasure";

let folders: string[] = [];
test.afterEach(async () => {
  await Promise.all(folders.map(removeDataFolder));
  folders = [];
});

for (const scale of [1, 1.5]) {
  for (const language of ["en", "zh-CN"] as const) {
    test(`display scaling ${scale} ${language}`, async () => {
      test.setTimeout(300_000);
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
        keepWindow: true,
        home,
        ownAi: programAt(bin, "claude"),
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
        switches: [`--force-device-scale-factor=${scale}`],
      });
      let askNote = "";
      try {
        await sizeAuditWindow(app, window, 1280, 800);
        await dismissChatSetup(window);
        await setLanguage(window, language);
        const capture = (name: string, probe?: Parameters<typeof measureScaling>[6]) =>
          measureScaling(app, window, info, name, scale, language, probe);
        await window.getByTestId("sidebar-home").click();
        await expect(window.getByTestId("home")).toBeVisible();
        await capture("home");
        const picture = `data:image/png;base64,${(
          await readFile(join(process.cwd(), "tests/fixtures/obsidian-vault/diagram.png"))
        ).toString("base64")}`;
        const note = await seedNote(window, "Harbour notes", (doc, blocks) => {
          const image = pictureBlock("Harbour", "Ferry");
          image.setAttribute("src", picture);
          blocks.insert(0, [
            plainParagraph("The harbour carried 412 passengers."),
            chartableTableBlock(),
            image,
            rewrittenParagraph(doc, "The old plan.", "The updated plan."),
          ]);
        });
        await window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          for (let index = 0; index < 49; index++) {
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
        await expect(async () => {
          await allItems(window).last().scrollIntoViewIfNeeded({ timeout: 3_000 });
        }).toPass({ timeout: 10_000 });
        const nearestCorner = async () => {
          const index = await allItems(window).evaluateAll(
            (items) =>
              items.reduce(
                (best, item, at) => {
                  const r = item.getBoundingClientRect();
                  const score = r.right / innerWidth + r.bottom / innerHeight;
                  return r.top >= 0 && r.bottom <= innerHeight && score > best.score
                    ? { at, score }
                    : best;
                },
                { at: 0, score: -1 },
              ).at,
          );
          return allItems(window).nth(index);
        };
        const menu = await openAllItemMenu(window, await nearestCorner());
        await capture("lower-right-menu", {
          open: async () => {
            if (!(await menu.isVisible())) await openAllItemMenu(window, await nearestCorner());
          },
          close: async () => {
            await window.keyboard.press("Escape");
            await menu.waitFor({ state: "hidden", timeout: 2_000 });
          },
        });
        await expect(menu).toBeHidden();
        await searchAll(window, "Harbour notes");
        await openFromAllByKey(window, `mind:${note}`);
        await window.getByTestId("mind-editor").first().locator("p").first().click();
        await capture("note-table-picture-change");
        await openExportOptions(window);
        await expect(window.getByTestId("export-dialog")).toBeVisible();
        const dialog = window.getByTestId("export-dialog");
        await capture("export-dialog", {
          open: async () => {
            if (!(await dialog.isVisible())) await openExportOptions(window);
          },
          close: async () => {
            await window.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden", timeout: 2_000 });
          },
        });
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
          await capture(name, {
            open: async () => {
              if (!(await window.getByTestId("viewer").isVisible())) {
                await openDocumentAt(window, { documentId: id });
                await window.getByTestId("viewer").waitFor({ state: "visible", timeout: 5_000 });
              }
              if (name === "pdf-beside-note") {
                await window.getByTestId("viewer").locator('[data-drawn="true"]').first().waitFor();
              } else {
                await window
                  .getByTestId("viewer")
                  .getByText("The harbour carried 412 passengers in June.")
                  .first()
                  .waitFor();
              }
            },
          });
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
        askNote = await writeNote(
          window,
          "Ferry plans",
          [{ text: "The ferry is late most days." }],
          { folderId },
        );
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
        keepWindow: true,
        ownAi: await installOwnAiDriverShim(checkedBin),
        switches: [`--force-device-scale-factor=${scale}`],
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
      });
      try {
        await dismissChatSetup(checked.window);
        await sizeAuditWindow(checked.app, checked.window, 1280, 800);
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
          {
            open: async () => {
              if (!(await claimCard.isVisible())) await mark.click();
              await claimCard.waitFor({ state: "visible", timeout: 2_000 });
            },
            close: async () => {
              await checked.window.keyboard.press("Escape");
              await claimCard.waitFor({ state: "hidden", timeout: 2_000 });
            },
          },
        );
      } finally {
        await checked.app.close();
      }
      const asked = await launchApp(data, {
        keepWindow: true,
        home,
        ownAi: programAt(bin, "claude"),
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
        switches: [`--force-device-scale-factor=${scale}`],
      });
      try {
        await sizeAuditWindow(asked.app, asked.window, 1280, 800);
        await dismissChatSetup(asked.window);
        await setLanguage(asked.window, language);
        await openAll(asked.window);
        await searchAll(asked.window, "Ferry plans");
        await openFromAllByKey(asked.window, `mind:${askNote}`);
        await writeFile(join(bin, "mode"), "ask-twenty");
        const group = asked.window.locator('[data-testid="tab-group"][data-focused]');
        const card = asked.window.getByTestId("own-ask-card").filter({ visible: true });
        await measureScaling(
          asked.app,
          asked.window,
          info,
          "note-conversation-ask",
          scale,
          language,
          {
            open: async () => {
              if (await card.isVisible()) return;
              await group.getByTestId("note-ask-input").click();
              await asked.window.keyboard.type("Check the ferry plans");
              await asked.window.keyboard.press("Enter");
              await card.waitFor({ state: "visible", timeout: 30_000 });
            },
            close: async () => {
              await card.getByTestId("own-ask-deny").click({ timeout: 2_000 });
              await card.waitFor({ state: "hidden", timeout: 2_000 });
            },
          },
        );
      } finally {
        await asked.app.close();
      }
    });
  }
}
