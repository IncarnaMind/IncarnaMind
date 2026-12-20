import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ReferencePatch } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * The prompts that teach a later feature (docs/agents/interaction.md, rule 14) wait for the
 * User's second own note or their first export of one of their own, the milestone Home's row
 * reads (gettingStarted.exported). The citation-style prompt waits for that milestone and still
 * shows after a restart.
 */

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "Spring tides happen at new moon and at full moon."] },
]);

const TIDES_RECORD: ReferencePatch = {
  type: "article-journal",
  title: "Tides and the Moon",
  authors: [{ family: "Bowler", given: "Diana E." }],
  issued: "2010",
  containerTitle: "Ocean Review",
  volume: "12",
  pages: "1–20",
  language: "en",
};

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
let claudeBin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
  claudeBin = await installOwnAiDriverShim(binDir);
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

const ownAiOptions = () => ({
  ownAi: claudeBin,
  extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  examples: false,
});

for (const language of ["en", "zh-CN"] as const) {
  test(`Citation style prompt waits for a second own note, and still shows after a restart (${language})`, async () => {
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    let { app, window } = await launchApp(dataDir, ownAiOptions());
    try {
      await setWindowSize(app, window, 900, 800);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await addDocuments(window, [join(sources, "Tides.pdf")]);
      const docId = await documentIdOf(window, "Tides");
      await (await coreOf(window)).evaluate(
        (core, [id, patch]) => core.updateReference(id, patch),
        [docId, TIDES_RECORD] as const,
      );

      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await pointAndClick(window, editor);
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "note",
        join: "inline",
        entries: [{ docId, quoteMatch: "Spring tides happen", text: "Spring tides {{H}}." }],
      });
      await askNoteOwnAi(window, "When do spring tides happen?");
      await expect(editor.getByTestId("citation").first()).toBeVisible();

      const prompt = window.getByTestId("citation-style-prompt");
      for (const width of [900, 1600]) {
        await setWindowSize(app, window, width, 800);
        await expect(prompt).toHaveCount(0);
      }

      // A second own Note unlocks the later prompt.
      await (await coreOf(window)).evaluate((core) => core.createMind({ title: "Second note" }));
      await expect(prompt).toBeVisible();
      await app.close();

      ({ app, window } = await launchApp(dataDir, ownAiOptions()));
      await setWindowSize(app, window, 1600, 800);
      await expect(window.getByTestId("citation-style-prompt")).toBeVisible();
    } finally {
      await app.close();
    }
  });
}
