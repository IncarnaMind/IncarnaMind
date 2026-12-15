import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { allItemByKey, openAll, openAllItemMenu, showAllAs } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

const STILLS_DIR = process.env.START_NOTE_STILLS_DIR ?? "";
const selectMod = { modifiers: ["ControlOrMeta"] } as const;

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
  if (STILLS_DIR) await mkdir(STILLS_DIR, { recursive: true });
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const activeAskInput = (window: Page) =>
  window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]:visible')
    .or(window.locator('[data-testid="note-ask-input"]:visible'))
    .first();

const activeScopeChip = (window: Page) =>
  window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-scope-chip"]:visible')
    .or(window.locator('[data-testid="note-ask-scope-chip"]:visible'))
    .first();

const activeEditor = (window: Page) =>
  window
    .locator('[data-testid="tab-group"][data-focused] .ProseMirror:visible')
    .or(window.locator(".ProseMirror:visible"))
    .first();

async function listMinds(window: Page) {
  return window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return bridge.listMinds();
  });
}

async function seedThreeDocuments(
  window: Page,
  folder: string,
): Promise<{ harbourId: string; stormId: string; tideId: string }> {
  const files = [
    ["Harbour Brief.md", "# Harbour Brief\n\nTwelve tide gauges operated in the harbour.\n"],
    ["Storm Log.md", "# Storm Log\n\nNorth gale gusts reached forty knots on Tuesday.\n"],
    ["Tide Table.md", "# Tide Table\n\nSpring high water reached four metres.\n"],
  ] as const;
  const paths: string[] = [];
  for (const [name, content] of files) {
    const filePath = join(folder, name);
    await writeFile(filePath, content);
    paths.push(filePath);
  }
  const ids = await window.evaluate(async (toAdd) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const group = await bridge.createLibraryGroup({ name: "Coast Archive", description: "" });
    const added = await bridge.addDocuments(toAdd, { groupId: group.id });
    const byName = new Map(added.documents.map((each) => [each.name, each.id]));
    return {
      harbourId: byName.get("Harbour Brief") ?? "",
      stormId: byName.get("Storm Log") ?? "",
      tideId: byName.get("Tide Table") ?? "",
    };
  }, paths);
  await expectReadyDocuments(window, 3);
  return ids;
}

for (const language of ["en", "zh-CN"] as const) {
  test(`Start a note from Documents opens a scoped Note with focus in the ask box, by menu, multi-select, keyboard, and double press (${language})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
    });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const seeded = await seedThreeDocuments(window, sources);
      await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.setOwnAiProgram("claude-code", true);
      });

      const oneLabel = language === "en" ? "Start a note from this Document" : "从此文档新建笔记";
      const threeLabel =
        language === "en" ? "Start a note from these 3 Documents" : "用这 3 个文档新建笔记";
      const threeTitle = language === "en" ? "3 Documents" : "3 个文档";

      // 1. One Document from its Document menu in All.
      await openAll(window);
      await showAllAs(window, "list");
      const harbourRow = allItemByKey(window, `document:${seeded.harbourId}`);
      await expect(harbourRow).toBeVisible();
      const singleMenu = await openAllItemMenu(window, harbourRow);
      const singleStart = singleMenu.getByTestId("document.startMind");
      await expect(singleStart).toHaveText(oneLabel);
      await singleStart.click();

      const askInput1 = activeAskInput(window);
      await expect(askInput1).toBeVisible({ timeout: 15_000 });
      await expect(askInput1).toBeFocused({ timeout: 10_000 });
      await expect(activeEditor(window).locator("h1")).toHaveText("Harbour Brief");
      await expect(window.getByTestId("undo-message")).toHaveCount(0);
      if (STILLS_DIR) {
        await window.screenshot({
          path: join(STILLS_DIR, `${language}-one-document.png`),
          animations: "disabled",
        });
      }

      const chip1 = activeScopeChip(window);
      await expect(chip1).toBeVisible({ timeout: 10_000 });
      await expect(chip1).toContainText("Harbour Brief");
      await expect(chip1).toHaveAttribute("data-scope-kind", "document");
      await expect(chip1).toHaveAttribute("data-scope-count", "1");
      await expect(chip1).not.toHaveAttribute("data-deleted", "");

      const mind1Id = await askInput1.getAttribute("data-note-ask-input");
      const mind1 = (await listMinds(window)).find((each) => each.id === mind1Id);
      expect(mind1?.title).toBe("Harbour Brief");
      expect(mind1?.folderId).toBeNull();

      // 2. Three Documents from multi-selection in All.
      await openAll(window);
      await showAllAs(window, "list");
      const rowA = allItemByKey(window, `document:${seeded.harbourId}`);
      const rowB = allItemByKey(window, `document:${seeded.stormId}`);
      const rowC = allItemByKey(window, `document:${seeded.tideId}`);
      await pointAndClick(window, rowA.getByTestId("all-open"), selectMod);
      await pointAndClick(window, rowB.getByTestId("all-open"), selectMod);
      await pointAndClick(window, rowC.getByTestId("all-open"), selectMod);
      await pointAndClick(window, rowB.getByTestId("all-open"), { button: "right" });
      const multiMenu = window.getByTestId("document-file-actions").filter({ visible: true });
      const multiStart = multiMenu.getByTestId("document.startMind");
      await expect(multiStart).toHaveText(threeLabel);
      await multiStart.click();

      const askInput3 = activeAskInput(window);
      await expect(askInput3).toBeVisible({ timeout: 15_000 });
      await expect(askInput3).toBeFocused({ timeout: 10_000 });
      await expect(activeEditor(window).locator("h1")).toHaveText(threeTitle);
      await expect(window.getByTestId("undo-message")).toHaveCount(0);
      if (STILLS_DIR) {
        await window.screenshot({
          path: join(STILLS_DIR, `${language}-three-documents.png`),
          animations: "disabled",
        });
      }

      const chip3 = activeScopeChip(window);
      await expect(chip3).toBeVisible({ timeout: 10_000 });
      await expect(chip3).toContainText(threeTitle);
      await expect(chip3).toHaveAttribute("data-scope-kind", "documents");
      await expect(chip3).toHaveAttribute("data-scope-count", "3");
      await expect(chip3).not.toHaveAttribute("data-deleted", "");
      const chip3Title = (await chip3.getAttribute("title")) ?? "";
      expect(chip3Title).toContain("Harbour Brief");
      expect(chip3Title).toContain("Storm Log");
      expect(chip3Title).toContain("Tide Table");

      const mind3Id = await askInput3.getAttribute("data-note-ask-input");
      const mind3 = (await listMinds(window)).find((each) => each.id === mind3Id);
      expect(mind3?.title).toBe(threeTitle);
      expect(mind3?.folderId).toBeNull();

      // 3. By keyboard (clear multi-selection, then Shift+F10 on a Document row -> ArrowDown -> Enter).
      await openAll(window);
      await showAllAs(window, "list");
      const clearSelection = window.getByTestId("all-selection-clear");
      if (await clearSelection.isVisible()) await clearSelection.click();
      const stormRow = allItemByKey(window, `document:${seeded.stormId}`);
      await stormRow.getByTestId("all-open").focus();
      await window.keyboard.press("Shift+F10");
      const kbMenu = window.getByTestId("document-file-actions").filter({ visible: true });
      await expect(kbMenu).toBeVisible();
      for (let step = 0; step < 15; step++) {
        const focusedTestId = await window.evaluate(() =>
          document.activeElement?.getAttribute("data-testid"),
        );
        if (focusedTestId === "document.startMind") break;
        await window.keyboard.press("ArrowDown");
      }
      await expect(kbMenu.getByTestId("document.startMind")).toBeFocused();
      await window.keyboard.press("Enter");

      const kbAskInput = activeAskInput(window);
      await expect(kbAskInput).toBeVisible({ timeout: 15_000 });
      await expect(kbAskInput).toBeFocused({ timeout: 10_000 });
      await expect(activeScopeChip(window)).toContainText("Storm Log");

      // 4. Double press does not create the Note twice.
      const beforeDouble = (await listMinds(window)).length;
      await openAll(window);
      await showAllAs(window, "list");
      const tideRow = allItemByKey(window, `document:${seeded.tideId}`);
      await tideRow.getByTestId("all-open").focus();
      await window.keyboard.press("Shift+F10");
      const doubleMenu = window.getByTestId("document-file-actions").filter({ visible: true });
      await expect(doubleMenu).toBeVisible();
      const doubleItem = doubleMenu.getByTestId("document.startMind");
      await doubleItem.focus();
      await doubleItem.evaluate((el) => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await expect(activeAskInput(window)).toBeVisible({ timeout: 15_000 });
      await expect(activeAskInput(window)).toBeFocused({ timeout: 10_000 });
      await expect(activeScopeChip(window)).toContainText("Tide Table");
      await expect.poll(async () => (await listMinds(window)).length).toBe(beforeDouble + 1);
    } finally {
      await app.close();
    }
  });

  test(`Start a note from a Document keeps the no-AI notice when no AI is connected (${language})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, 1280, 800);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const seeded = await seedThreeDocuments(window, sources);

      await openAll(window);
      await showAllAs(window, "list");
      const menu = await openAllItemMenu(
        window,
        allItemByKey(window, `document:${seeded.harbourId}`),
      );
      await menu.getByTestId("document.startMind").click();

      await expect(activeEditor(window).locator("h1")).toHaveText("Harbour Brief", {
        timeout: 15_000,
      });
      const expectedNotice = language === "en" ? "Asking needs your AI" : "提问需要你的 AI";
      await expect(window.getByTestId("note-ask-no-ai")).toContainText(expectedNotice, {
        timeout: 15_000,
      });
      await expect(window.getByTestId("undo-message")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
