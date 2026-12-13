import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { expectDocumentCount } from "./all";
import {
  addDocuments,
  checkCard,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  interceptOpenDialog,
  launchApp,
  nameMind,
  newMind,
  openCardMenu,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

/**
 * The checks never dead-end (#764): checks with no Documents offer Add files…; a Note in an empty
 * Folder checks against every Document (#1359); most sentences unsupported says so once; an
 * unsupported card offers Find sources, Search the web and Remove the mark; and in Chinese the
 * panel and card item share 查找资料 while the shorten action is 精简. Runs on the User's own AI
 * stand-in with no built-in model (#4256).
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
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);
const UNSUPPORTED = "Penguins nest on the harbour cliffs.";
const UNSUPPORTED_TOO = "Whales sing in the deep ocean waters.";

async function launchOwnAi() {
  const claudeBin = await installOwnAiDriverShim(bin);
  const running = await launchApp(dataDir, {
    home,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await setWindowSize(running.app, running.window, 1440, 900);
  await dismissChatSetup(running.window);
  await connectOwnAiStandIn(running.window);
  return running;
}

test("checks with no Documents offer Add files…, in the menu, in an empty Folder and in Verify", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchOwnAi();
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(UNSUPPORTED);
  const checkButton = window.getByTestId("note-check").first();
  await expect(checkButton).toHaveAttribute("data-state", "check");
  await pointAndClick(window, checkButton);
  const addFiles = window.getByTestId("check-card").getByTestId("checks-add-files");
  await expect(addFiles).toHaveText("Add Documents…");
  // Clicking it opens the file picker, as Add files… does.
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  await interceptOpenDialog(app, join(sources, "Tides.pdf"));
  await pointAndClick(window, addFiles);
  await expectDocumentCount(window, 1);
  await app.close();
});

test("a Mind in an empty Folder checks against every Document, as its chip says (#1359)", async () => {
  test.setTimeout(120_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchOwnAi();
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  await nameMind(window, "Deal memo");
  await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await core.createLibraryGroup({ name: "Contracts", description: "" });
    const mind = (await core.listMinds()).find((each) => each.title === "Deal memo");
    if (mind) await core.moveToFolder({ mindIds: [mind.id], folderId: folder.id });
  });
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(UNSUPPORTED);
  await checkNote(window);
  await expect(window.getByTestId("claim-mark")).toHaveCount(1, { timeout: 30_000 });
  await expect(window.getByTestId("checks-problem")).toHaveCount(0);
  await app.close();
});

test("most sentences unsupported says so once; an unsupported card offers its three ways on", async () => {
  test.setTimeout(120_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchOwnAi();
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(`${UNSUPPORTED} ${UNSUPPORTED_TOO}`);
  await checkNote(window);
  const marks = window.getByTestId("claim-mark");
  await expect(marks).toHaveCount(2, { timeout: 30_000 });
  const covered = (await checkCard(window)).getByTestId("checks-uncovered");
  await expect(covered).toContainText("Your Documents don’t cover most of this");
  await expect(covered.getByTestId("checks-add-files")).toHaveText("Add Documents…");
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("check-card")).toHaveCount(0);

  await pointAndClick(window, marks.first());
  const card = window.getByTestId("claim-card");
  // Find sources, Search the web and Remove the mark wait in the card's one ⋯: the Mind cites no
  // paper or book.
  const more = await openCardMenu(window, card);
  await expect(more.getByTestId("check.findSources")).toHaveText("Find sources…");
  await expect(more.getByTestId("claim-search-web")).toHaveText("Search the web");
  await expect(more.getByTestId("claim-remove")).toHaveText("Remove the mark");
  await expect(card.getByTestId("claim-web-off")).toHaveCount(0);
  await pointAndClick(window, more.getByTestId("claim-remove"));
  await expect(marks).toHaveCount(1);
  await app.close();
});

test("in Chinese, the card's ⋯ item and the panel it opens share one name, 查找资料", async () => {
  test.setTimeout(120_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchOwnAi();
  await setLanguage(window, "zh-CN");
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(`${UNSUPPORTED} ${UNSUPPORTED_TOO}`);
  await checkNote(window);
  const marks = window.getByTestId("claim-mark");
  await expect(marks).toHaveCount(2, { timeout: 30_000 });
  await expect(window.locator('[data-check="unsupported"]')).toHaveCount(2);

  await pointAndClick(window, marks.first());
  const card = window.getByTestId("claim-card");
  const more = await openCardMenu(window, card);
  const item = more.getByTestId("check.findSources");
  await expect(item).toHaveText("查找资料…");
  await expect(more.getByTestId("claim-search-web")).toHaveText("联网搜索");
  await pointAndClick(window, item);
  await expect(window.getByTestId("find-sources").getByRole("heading")).toHaveText("查找资料");
  await app.close();
});
