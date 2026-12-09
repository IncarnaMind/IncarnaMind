import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import { expectDocumentCount, expectDocumentStatus, openFromAll } from "./all";
import {
  addDocuments,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  leaveFirstOpen,
  nameMind,
  newMind,
  openExample,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
} from "./ownAiStandIn";

/**
 * A check's result stays as it was (#819): never marked "needs re-check" by a
 * change of interface language or a relaunch, only by a change to the
 * sentence, a Document it relied on or the Mind's Folder (#96). An example's
 * Documents, which a language change would swap, stay while a check relies on them.
 * Runs on the User's own AI stand-in with no built-in model (#4256).
 */
let dataDir: string;
let sources: string;
let bin: string;
let home: string;
let scenario: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  home = await createDataFolder();
  scenario = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(bin);
  await removeDataFolder(home);
  await removeDataFolder(scenario);
});

const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);
const WRONG = "Harbours publish the times of high water every 6 months.";
const QUOTE = "Harbours publish the times of high water every 12 months.";

async function closeCheckCardIfOpen(window: Page) {
  const card = window.getByTestId("check-card");
  if (await card.isVisible()) {
    await window.keyboard.press("Escape");
    await expect(card).toBeHidden();
  }
}

test("a Contradicted result keeps its mark and card after a change of language and a relaunch; editing the sentence makes it need a re-check", async () => {
  test.setTimeout(150_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const claudeBin = await installOwnAiDriverShim(bin);
  const first = await launchApp(dataDir, {
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await setWindowSize(first.app, first.window, 1440, 900);
  await dismissChatSetup(first.window);
  await connectOwnAiStandIn(first.window);
  await addDocuments(first.window, [join(sources, "Tides.pdf")]);
  await newMind(first.window);
  await nameMind(first.window, "Memo");
  const editor = first.window.getByTestId("mind-editor");
  await editor.click();
  await first.window.keyboard.type(WRONG);
  await checkNote(first.window);
  const mark = first.window.getByTestId("claim-mark");
  await expect(mark).toHaveAttribute("data-check", "contradicted", { timeout: 30_000 });
  await closeCheckCardIfOpen(first.window);

  // The language changes: the same mark, and its card still says the same.
  await setLanguage(first.window, "zh-CN");
  await expect(mark).toHaveAttribute("data-check", "contradicted");
  await pointAndClick(first.window, mark);
  await expect(first.window.getByTestId("claim-card").getByTestId("claim-quote")).toHaveText(QUOTE);
  await first.window.keyboard.press("Escape");
  await setLanguage(first.window, "en");
  await expect(mark).toHaveAttribute("data-check", "contradicted");
  await first.app.close();

  // Relaunched: the same.
  const again = await launchApp(dataDir, {
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await setWindowSize(again.app, again.window, 1440, 900);
  await assertNoBuiltInChatModel(again.window);
  await openFromAll(again.window, "Memo", false);
  const markAgain = again.window.getByTestId("claim-mark");
  await expect(markAgain).toHaveAttribute("data-check", "contradicted");
  await pointAndClick(again.window, markAgain);
  await expect(again.window.getByTestId("claim-card").getByTestId("claim-quote")).toHaveText(QUOTE);
  await again.window.keyboard.press("Escape");

  // Editing the sentence is what makes it need a re-check.
  const lineAgain = again.window.getByTestId("mind-editor").locator(":scope > p").first();
  await slideSelect(again.window, lineAgain, "6");
  await again.window.keyboard.type("7");
  await expect(markAgain).toHaveAttribute("data-check", "needs-recheck");
  await again.app.close();
});

test("an example's Documents a check relies on stay when the language changes, and so does the check", async () => {
  test.setTimeout(150_000);
  const claudeBin = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await setWindowSize(app, window, 1440, 900);
  await leaveFirstOpen(window);
  await expectDocumentCount(window, 2);
  await connectOwnAiStandIn(window);
  // Checking inside the example Note lends the example's Documents to the User's own AI (#3791).
  await openExample(window);
  const editor = window.getByTestId("mind-editor");
  await editor.locator(":scope > p").last().click();
  await window.keyboard.type(
    "Net debt to EBITDA was 3.1 times at the end of the quarter, up from 2.7 times at the half year.",
  );
  await checkNote(window);
  const supported = window
    .getByTestId("claim-mark")
    .and(window.locator('[data-check="supported"]'))
    .first();
  await expect(supported).toHaveAttribute("data-check", "supported", { timeout: 30_000 });
  const beforeCount = await window
    .getByTestId("claim-mark")
    .and(window.locator('[data-check="supported"]'))
    .count();
  expect(beforeCount).toBeGreaterThan(0);

  await setLanguage(window, "zh-CN");
  await expect(supported).toHaveAttribute("data-check", "supported");
  await expect(
    window.getByTestId("claim-mark").and(window.locator('[data-check="needs-recheck"]')),
  ).toHaveCount(0);
  await setLanguage(window, "en");
  await expect(supported).toHaveAttribute("data-check", "supported");
  await expect(
    window.getByTestId("claim-mark").and(window.locator('[data-check="needs-recheck"]')),
  ).toHaveCount(0);
  await app.close();
});

test("with the examples kept and All Documents searched, a Contradicted result on the User's own Document stays after a change of language, and so does its card", async () => {
  test.setTimeout(150_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const claudeBin = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await setWindowSize(app, window, 1440, 900);
  await leaveFirstOpen(window);
  await expectDocumentCount(window, 2);
  await connectOwnAiStandIn(window);
  await window.getByTestId("add-documents-input").setInputFiles([join(sources, "Tides.pdf")]);
  await expectDocumentStatus(window, "Tides");
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(WRONG);
  await checkNote(window);
  const mark = window.getByTestId("claim-mark");
  await expect(mark).toHaveAttribute("data-check", "contradicted", { timeout: 30_000 });
  await closeCheckCardIfOpen(window);

  await setLanguage(window, "zh-CN");
  await expect(mark).toHaveAttribute("data-check", "contradicted");
  await pointAndClick(window, mark);
  const card = window.getByTestId("claim-card");
  await expect(card.getByTestId("claim-quote")).toHaveText(QUOTE);
  await window.keyboard.press("Escape");
  await setLanguage(window, "en");
  await expect(mark).toHaveAttribute("data-check", "contradicted");
  await app.close();
});
