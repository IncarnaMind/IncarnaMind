import { expect, type Page, test } from "@playwright/test";
import { openAll, openFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  mindWrittenBefore,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showCountWhileWriting,
} from "./app";
import { endFeel, startFeel } from "./feel";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const editorOf = (window: Page) => window.locator('[data-testid="mind-editor"]:visible');

test("Chinese interface and IME composition in a Note and in All", async () => {
  test.setTimeout(150_000);
  const run = await startFeel(dataDir, "chinese");
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setLanguage(window, "zh-CN");

  await mindWrittenBefore(
    window,
    "港口日志",
    Array.from({ length: 30 }, (_, index) => ({
      note: `第 ${index + 1} 段：本周港口记录到港船只、潮汐时间、货物装卸与码头天气情况。`,
    })),
  );

  await feel.step("open Chinese Note", async () => {
    await openFromAll(window, "港口日志", false);
    await expect(editorOf(window)).toContainText("第 1 段：");
  });
  await feel.step("show word count", async () => {
    await showCountWhileWriting(window);
  });

  await feel.step(
    "compose Chinese through IME",
    async () => {
      await pointAndClick(window, editorOf(window).getByText("第 1 段："));
      await focusSettled(window, editorOf(window));
      await window.keyboard.press("End");
      const cdp = await window.context().newCDPSession(window);
      try {
        for (const [steps, text] of [
          [["gang", "gangkou"], "港口"],
          [["mei", "meitian"], "每天"],
          [["gong", "gongbu"], "公布高潮时间。"],
        ] as const) {
          for (const composition of steps) {
            await cdp.send("Input.imeSetComposition", {
              text: composition,
              selectionStart: composition.length,
              selectionEnd: composition.length,
            });
          }
          await cdp.send("Input.insertText", { text });
        }
      } finally {
        await cdp.detach();
      }
      await expect(editorOf(window)).toContainText("港口每天公布高潮时间。");
    },
    { actedOn: "mind-editor" },
  );

  await feel.step(
    "Undo Chinese input",
    async () => {
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editorOf(window)).not.toContainText("公布高潮时间。");
    },
    { actedOn: "mind-editor" },
  );

  const settingsButton = window.getByRole("button", { name: "设置" });
  const settings = window.getByTestId("settings");
  await feel.step("open Settings in Chinese", async () => {
    await pointAndClick(window, settingsButton);
    await expect(settings).toBeVisible();
    await expect(settings.getByTestId("settings-nav-general")).toHaveText("通用");
  });

  await feel.step("close Settings in Chinese", async () => {
    await window.keyboard.press("Escape");
    await expect(settings).toBeHidden();
  });
  await feel.expectFocus("close Settings in Chinese", settingsButton);

  await feel.step("search in All in Chinese", async () => {
    await openAll(window);
    await pointAndClick(window, window.getByTestId("all-search-button"));
    const search = window.getByTestId("all-search");
    await expect(search).toBeFocused();
    const cdp = await window.context().newCDPSession(window);
    try {
      await cdp.send("Input.imeSetComposition", {
        text: "gangkou",
        selectionStart: 7,
        selectionEnd: 7,
      });
      await cdp.send("Input.insertText", { text: "港口" });
    } finally {
      await cdp.detach();
    }
    await expect(search).toHaveValue("港口");
    await expect(window.getByTestId("all-open").filter({ hasText: "港口日志" })).toBeVisible();
  });

  await endFeel(run);
});
