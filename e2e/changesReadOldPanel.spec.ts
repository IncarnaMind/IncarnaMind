import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useLocalChatModel,
} from "./app";

/*
 * Old-panel-only case split from e2e/changesRead.spec.ts (#4256, List 2):
 * built-in editSelection's "Kept 1 Block the edit left out" (`applied-kept`) when a reply replaces
 * a list item without quoting the old one. Stays untouched with fakeChat and assistantPanel: true
 * until #4257 removes the old panel.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

/** A Mind with a heading and a bulleted list under it, typed as the User would. */
async function listWith(window: Page, heading: string, items: readonly string[]): Promise<Locator> {
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(`## ${heading}`);
  await window.keyboard.press("Enter");
  await window.keyboard.type("- ");
  for (const [index, item] of items.entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(item);
  }
  await expect(editor.locator("li")).toHaveText(items);
  return editor;
}

/** ⌘J over the whole Mind, saying what to change, and the edit applied. */
async function changeAll(window: Page, instruction: string) {
  await window.keyboard.press("ControlOrMeta+a");
  await window.keyboard.press("ControlOrMeta+j");
  await expect(window.getByTestId("composer-input")).toBeFocused();
  await window.keyboard.type(instruction);
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("edit-pending")).toHaveCount(0);
}

for (const language of ["en", "zh-CN"] as const) {
  // A reply without names doesn't say the old item goes, and the new one says none of its words: it is added, and the old one stays as left out (#2356).
  test(`a résumé's list item replaced by one about something else, the reply not quoting the old one: the new item comes once, the old one stays as left out, and the line says a paragraph was added (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1100, 760);
    const [heading, items, old, made, start] =
      language === "en"
        ? [
            "Experience",
            [
              "Led quarterly forecasting for a team of twelve analysts",
              "Presented findings to the board every month",
              "Cut the month-end close from ten days to six",
            ],
            "Led quarterly forecasting for a team of twelve analysts",
            "Ran the forecast cycle each quarter",
            "Ran the forecast cycle each…",
          ]
        : [
            "教育经历",
            ["2016.09—2018.06 上海财经大学 会计学 硕士", "2012.09—2016.06 复旦大学 金融学 学士"],
            "2016.09—2018.06 上海财经大学 会计学 硕士",
            "2018.10—至今 Quillmere Hart Advisory, Senior Manager",
            "2018.10—至今 Quillmere Hart…",
          ];
    const editor = await listWith(window, heading, items);

    await changeAll(
      window,
      language === "en" ? `replace ${old} with ${made}` : `把${old}换成${made}`,
    );

    const line = editor.getByTestId("applied-line");
    await expect(line.getByTestId("applied-count")).toHaveText(
      translate(language, "edit.added.named", { start }),
    );
    // The old item's own line, "Kept 1 Block the edit left out · Remove it", sits in its list item.
    await expect(editor.locator("li")).toContainText(
      items.flatMap((item) => (item === old ? [made, old] : [item])),
    );
    await expect(editor.locator("li")).toHaveCount(items.length + 1);
    await expect(editor.getByTestId("applied-kept")).toHaveCount(1);
    await motionSettled(window);
    await screenshot(window, `changes-item-replaced-${language}`);
    await app.close();
  });
}
