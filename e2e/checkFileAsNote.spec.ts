import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel, installAcpDryRunShim } from "./ownAiStandIn";

/*
 * A Word file whose User has only a program that checks Notes (#4343): the file's Check offers to
 * check it as a Note, and the marks land there. Antigravity is the scripted ACP stand-in, with no
 * model and no key.
 */

const FERRY = "The 07:40 crossing leaves from Pier 2.";
const OFFICE = "The harbour office opens at 08:00 on weekdays.";

let dataDir: string;
let sources: string;
let ownBin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, ownBin]) await removeDataFolder(folder);
});

const core = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

for (const language of ["en", "zh-CN"] as const) {
  // protects=#4343: with only Antigravity set up, a Word file's Check offers one button that makes the file's Note in the file's Folder, opens it and checks it there against the source and never the file; pressed again it opens the same Note, checked, and asks nothing; a workbook keeps the line that names the programs that check files; fails_when=the card ends at "can't check files", a second Note or request is made, the Note cites its own file, or the workbook gets the button
  test(`a Word file is checked as a Note where the User's AI checks only Notes (${language})`, async () => {
    test.setTimeout(180_000);
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const files = {
      source: join(sources, "Harbour.md"),
      report: join(sources, "Harbour report.docx"),
      trips: join(sources, "Trips.csv"),
    };
    await writeFile(files.source, `# Harbour\n\n${FERRY}\n\n${OFFICE}\n`);
    await writeFile(files.report, wordFile({ body: `${paragraph(FERRY)}${paragraph(OFFICE)}` }));
    await writeFile(files.trips, "Quarter,Trips\nSpring,120\n");
    const agy = await installAcpDryRunShim(ownBin);
    const { app, window } = await launchApp(dataDir, {
      extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agy },
    });
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1440, 900);
      const bridge = await core(window);
      const folderId = await bridge.evaluate(async (incarnamind, paths) => {
        const folder = await incarnamind.createLibraryGroup({
          name: "Kestrel Bay",
          description: "",
        });
        await incarnamind.addDocuments(paths, { groupId: folder.id });
        await incarnamind.setOwnAiProgram("antigravity", true);
        return folder.id;
      }, Object.values(files));
      await expectReadyDocuments(window, 3);

      const card = window.getByTestId("file-check-card");
      const press = async (name: string) => {
        await openDocumentFromAll(window, name);
        await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check"));
        await expect(card).toBeVisible({ timeout: 15_000 });
      };
      const made = () =>
        bridge.evaluate(async (c) =>
          (await c.listMinds())
            .filter((mind) => mind.title === "Harbour report")
            .map(({ id, folderId: of }) => ({ id, folderId: of })),
        );

      await press("Harbour report");
      await expect(card).toContainText(t("checks.file.asNote", { agent: "Antigravity" }));
      await motionSettled(window);
      await test.info().attach(`card (${language})`, {
        body: await window.screenshot(),
        contentType: "image/png",
      });
      const button = card.getByTestId("file-check-as-note");
      await expect(button).toHaveText(t("checks.file.checkAsNote"));
      await pointAndClick(window, button);

      await expect(frontMind(window).getByTestId("mind-editor")).toContainText(FERRY);
      await expect(card).toBeHidden();
      await expect(noteCheck(window)).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
      const [note, ...others] = await made();
      expect(others).toEqual([]);
      expect(note?.folderId).toBe(folderId);
      const noteId = note?.id ?? "";
      const state = await bridge.evaluate(
        async (c, id) => (await c.checkStates([{ kind: "note", mindId: id }]))[0],
        noteId,
      );
      expect(state).toMatchObject({ kind: "checked", total: 2, look: 0 });
      const turns = () => bridge.evaluate((c, id) => c.noteTurnsForMind(id), noteId);
      expect(await turns()).toHaveLength(1);

      await press("Harbour report");
      await runCommandNamed(window, "check.asNote", "checks.file.checkAsNote");
      await expect(frontMind(window).getByTestId("mind-editor")).toContainText(FERRY);
      await expect(noteCheck(window)).toHaveAttribute("data-state", "checked");
      expect(await made()).toHaveLength(1);
      expect(await turns()).toHaveLength(1);

      await press("Trips");
      await expect(card).toContainText("Claude Code");
      await expect(card.getByTestId("file-check-as-note")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
