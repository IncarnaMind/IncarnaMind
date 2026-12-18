import { expect, type Page, test } from "@playwright/test";
import {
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

async function writeMind(window: Page, lines: string[]) {
  await newMind(window);
  await enterContent(window);
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(line);
  }
}

test("with a sentence selected, ⌘K finds the one check by check, find support, 核对 and 出处, and the checks say what each is for", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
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
