import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  askInAssistant,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
  useLocalChatModel,
} from "./app";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const palette = (window: Page) => window.getByTestId("palette");
const group = (window: Page, id: string) =>
  palette(window).locator(`[data-testid="palette-group"][data-group="${id}"]`);

async function openPalette(window: Page) {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(palette(window)).toBeVisible();
  await expect(window.getByTestId("palette-search")).toBeFocused();
}

async function writeMind(window: Page, lines: string[]) {
  await newMind(window);
  await enterContent(window);
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(line);
  }
}

test("finds the words in a conversation and opens a conversation found by its name in the assistant", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  const sources = join(dataDir, "sources");
  await mkdir(sources);
  await writeFile(join(sources, "Rate card.txt"), "Cold-chain rates by carrier.");
  await writeMind(window, ["Contract checklist"]);
  await askInAssistant(window, "Which carriers end in 2027?");

  // Words only in the scripted Answer.
  await openPalette(window);
  await window.keyboard.type("streams");
  await expect(group(window, "conversationText").getByTestId("palette-item").first()).toContainText(
    "Which carriers end in 2027",
  );
  await window.keyboard.press("Escape");
  await expect(palette(window)).toBeHidden();

  // A conversation found by its name opens in the assistant.
  await pointAndClick(window, window.getByTestId("assistant-new-chat"));
  await openPalette(window);
  await window.keyboard.type("carriers 2027");
  const found = group(window, "conversations").getByTestId("palette-item").first();
  await expect(found).toContainText("Which carriers end in 2027");
  await window.keyboard.press("Enter");
  await expect(
    window.getByTestId("assistant").getByTestId("assistant-question").last(),
  ).toContainText("Which carriers end in 2027?");
  await app.close();
});

test("with a sentence selected, ⌘K finds the one check by check, find support, 核对 and 出处, and the checks say what each is for", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await writeMind(window, ["Harbours publish the times of high water every year."]);
  const line = window.locator(".ProseMirror p").filter({ hasText: "Harbours publish" });
  const row = (key: string) => palette(window).locator(`[data-key="command:${key}"]`);

  const search = async (query: string) => {
    await slideSelect(window, line, "Harbours publish");
    await pointAndClick(window, window.getByTestId("sidebar-search"));
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type(query);
  };

  for (const query of ["check", "find support"]) {
    await search(query);
    await expect(row("check.againstDocuments")).toHaveText("Check against Documents");
    await expect(palette(window).locator('[data-key^="command:check."]')).toHaveCount(1);
    if (query === "check") {
      await expect(row("mind.check").getByTestId("palette-purpose")).toHaveText(
        "Checks this note’s Citations, sentences and figures against your Documents, and contradictions in its Folder",
      );
      await expect(row("mind.checkContradictions").getByTestId("palette-purpose")).toHaveText(
        "Where your Documents disagree with this note’s Citations",
      );
    }
    await window.keyboard.press("Escape");
    await expect(palette(window)).toBeHidden();
  }

  for (const query of ["verify", "cite", "find sources"]) {
    await search(query);
    await expect(row("check.againstDocuments")).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(palette(window)).toBeHidden();
  }

  await setLanguage(window, "zh-CN");
  for (const query of ["核对", "出处"]) {
    await search(query);
    await expect(row("check.againstDocuments")).toHaveText("对照文档核对");
    await expect(palette(window).locator('[data-key^="command:check."]')).toHaveCount(1);
    if (query === "核对") {
      await expect(row("mind.check").getByTestId("palette-purpose")).toHaveText(
        "对照文档核对这篇笔记的引用、句子和数字，以及文件夹中的矛盾",
      );
    }
    await window.keyboard.press("Escape");
    await expect(palette(window)).toBeHidden();
  }

  await search("矛盾");
  await expect(row("mind.checkContradictions").getByTestId("palette-purpose")).toHaveText(
    "你的文档与这篇笔记的引用不一致的地方",
  );
  await app.close();
});

test("with nothing named so, “Ask …” asks in the assistant; the assistant's commands are in the list", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await writeMind(window, ["Supplier review"]);

  await openPalette(window);
  await window.keyboard.type("dock left");
  await expect(group(window, "actions")).toContainText("Assistant:");
  await window.keyboard.press("Escape");

  await openPalette(window);
  const question = "how long is the warranty on the chillers";
  await window.keyboard.type(question);
  await expect(window.getByTestId("palette-empty")).toHaveText("No matches in names or text");
  const ask = group(window, "ask").getByTestId("palette-item");
  await expect(ask).toContainText(`Ask “${question}”`);
  await expect(ask).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("Enter");
  await expect(palette(window)).toBeHidden();
  const assistant = window.getByTestId("assistant");
  await expect(assistant.getByTestId("assistant-question").last()).toContainText(question);
  await expect(assistant.getByTestId("assistant-answer").last()).toHaveAttribute(
    "data-status",
    "done",
    { timeout: 15_000 },
  );
  await app.close();
});

test("while the words inside are still being searched for, the Ask row is not lit; the match, once found, is the row lit", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await writeMind(window, ["Supplier review", "The pilot boarded near Rotterdam at dawn."]);
  await newMind(window);

  await openPalette(window);
  await window.evaluate(() => {
    const lit: string[] = [];
    (globalThis as unknown as { lit: string[] }).lit = lit;
    new MutationObserver(() => {
      for (const row of document.querySelectorAll(
        '[data-testid="palette-item"][aria-selected="true"]',
      )) {
        const kind = row.getAttribute("data-kind") ?? "";
        if (lit.at(-1) !== kind) lit.push(kind);
      }
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-selected"],
    });
  });
  await window.keyboard.type("Rotterdam");
  await expect(group(window, "ask")).toBeVisible();
  const note = group(window, "notes").getByTestId("palette-item");
  await expect(note).toHaveAttribute("aria-selected", "true");
  const lit = await window.evaluate(() => (globalThis as unknown as { lit: string[] }).lit);
  expect(lit).not.toContain("ask");
  await app.close();
});

test('with words typed, the last row is Ask “words”: Enter opens the first match, and Enter on the last row asks the assistant; ">" is for actions only', async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await writeMind(window, ["Supplier review"]);
  await newMind(window);

  await openPalette(window);
  await window.keyboard.type("supplier");
  await expect(group(window, "minds")).toContainText("Supplier review");
  const rows = palette(window).getByTestId("palette-item");
  await expect(rows.last()).toHaveAttribute("data-kind", "ask");
  await expect(rows.last()).toContainText("Ask “supplier”");
  await expect(group(window, "ask")).toBeVisible();
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("ArrowUp");
  await expect(rows.last()).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("Enter");
  await expect(palette(window)).toBeHidden();
  const assistant = window.getByTestId("assistant");
  await expect(assistant.getByTestId("assistant-question").last()).toContainText("supplier");

  await openPalette(window);
  await window.keyboard.type("new note");
  await expect(group(window, "actions")).toContainText("New note");
  await expect(rows.last()).toContainText("Ask “new note”");

  await window.keyboard.press("ControlOrMeta+a");
  await window.keyboard.type(">rename");
  await expect(group(window, "ask")).toHaveCount(0);
  await app.close();
});
