import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  askInAssistant,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  linkFolderFromSidebar,
  newMind,
  openSteps,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";

/**
 * Assistant-panel-only assertion split from `e2e/citationName.spec.ts` (#4256, List 2):
 * the built-in Answer's search steps show the Document's current name after rename and its
 * stored name once deleted.
 */
const FERRY = buildPdf([
  { lines: ["Ferry crossings", "The ferry crosses the bay twice a day."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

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

const bridge = (window: Page) => ({
  names: () =>
    window.evaluate(async () =>
      (
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments()
      ).map((document) => document.name),
    ),
  remove: () =>
    window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      for (const document of await core.listDocuments()) await core.deleteDocument(document.id);
    }),
});

test("an assistant Answer's steps show a Document's current name after rename and the stored one once deleted", async () => {
  const library = join(sources, "Library");
  await mkdir(library);
  await writeFile(join(library, "Ferry.pdf"), FERRY);
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  try {
    await setWindowSize(app, window, 1400, 900);
    await dismissChatSetup(window);
    await connectLocalChatModel(window);
    await linkFolderFromSidebar(app, window, library);
    await expectReadyDocuments(window, 1);
    await newMind(window);
    await pointAndClick(window, window.getByTestId("mind-editor"));
    const answer = await askInAssistant(window, "When do spring tides happen?");
    const source = (await openSteps(window, answer)).getByTestId("answer-step-source");
    await expect(source.locator(".answer-step-source-name")).toHaveText("Ferry");

    await rename(join(library, "Ferry.pdf"), join(library, "Ferry-timetable.pdf"));
    await expect
      .poll(() => bridge(window).names(), { timeout: 15_000 })
      .toEqual(["Ferry-timetable"]);
    await expect(source.locator(".answer-step-source-name")).toHaveText("Ferry-timetable");

    await bridge(window).remove();
    await expect.poll(() => bridge(window).names()).toEqual([]);
    await expect(source.locator(".answer-step-source-name")).toHaveText("Ferry");
  } finally {
    await app.close();
  }
});
