import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  askInAssistant,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  removeDataFolder,
  setWindowSize,
} from "./app";

/**
 * Assistant-panel-only test split from `e2e/citationNumbersHidden.spec.ts` (#4256, List 2):
 * an Answer in the old assistant panel keeps its chips while the Note's are hidden.
 */
const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
  { lines: ["Tide tables", "The tables come in two parts, one for each half of the year."] },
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

test("an Answer in the assistant keeps its chips while the Note's are hidden", async () => {
  test.setTimeout(240_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    citationNumbers: false,
    assistantPanel: true,
  });
  await dismissChatSetup(window);
  await connectLocalChatModel(window);
  await setWindowSize(app, window, 1440, 900);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  await window.getByTestId("mind-editor").click();
  const answer = await askInAssistant(window, "When do harbours publish the times of high water?");
  const chip = answer.getByTestId("citation-chip").first();
  await expect(chip).toBeVisible();
  await expect(chip).not.toHaveClass(/citation-marker--hidden/);
  expect(await chip.evaluate((each) => each.getBoundingClientRect().width)).toBeGreaterThan(0);
  await app.close();
});
