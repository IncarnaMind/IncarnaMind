import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  addDocuments,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  removeDataFolder,
} from "./app";

const CHAOXI = [
  "# 潮汐",
  "",
  "大潮出现在新月和满月前后，这时太阳和月亮的引力叠加在一起。",
  "",
  "港口每年公布高潮时刻表。",
  "",
].join("\n");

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

/** The paragraph being written: the last one in the Mind. */
const lastParagraph = (window: Page) =>
  window.getByTestId("mind-editor").locator(":scope > p").last();

test("in Chinese: suggestions turned on in Settings give Chinese grey text from a Chinese Document, accepted with a found Citation", async () => {
  await writeFile(join(sources, "潮汐.md"), CHAOXI);
  const { window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ user: { language: "zh-CN" } });
  });
  await connectLocalChatModel(window);
  await addDocuments(window, [join(sources, "潮汐.md")]);

  await window.getByRole("button", { name: "设置" }).click();
  const settings = window.getByTestId("settings");
  await settings.getByTestId("settings-nav-general").click();
  const section = settings.getByTestId("suggestion-settings");
  await expect(section).toContainText("写作时根据我的文档给出建议");
  await section.getByTestId("suggestion-switch").click();
  await expect(section.getByTestId("suggestion-switch")).toBeChecked();
  // No tally before there is a suggestion.
  await expect(section.getByTestId("suggestion-counts")).toHaveCount(0);
  await window.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(
    "港口测量要看潮汐的规律，工作人员记录每天的水位变化。每个月有两次大潮出现在新月和满月前后，",
  );
  const suggestion = window.getByTestId("suggestion");
  await expect(suggestion).toBeVisible();
  // No space between Chinese text and the suggestion.
  await expect(lastParagraph(window)).toContainText(
    "新月和满月前后，这时太阳和月亮的引力叠加在一起。",
  );
  await expect(window.getByTestId("suggestion-citation")).toHaveAttribute("title", /^来自潮汐/);
  await expect(suggestion).toHaveAttribute("aria-label", /^建议：/);

  await window.keyboard.press("Tab");
  await expect(suggestion).toHaveCount(0);
  await expect(lastParagraph(window)).toContainText("前后，这时太阳和月亮的引力叠加在一起。");
  await expect(lastParagraph(window).getByTestId("citation")).toHaveAttribute(
    "data-check",
    "found",
  );
});
