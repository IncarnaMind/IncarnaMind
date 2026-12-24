import { expect, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  enterContent,
  launchApp,
  leaveFirstOpen,
  newMind,
  openExample,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/**
 * One sentence says what a Mind is where the User first meets it (#721): on the first empty
 * Mind's first line until something is written, and in New note's tooltip; in English and
 * Chinese.
 */

const SENTENCE = {
  en: "A note: write here, ask your Documents, and check it against them.",
  "zh-CN": "笔记：在这里写作、向文档提问，再对照文档核对。",
} as const;
const TOOLTIP = {
  en: "New note: write and ask your AI",
  "zh-CN": "新建笔记：写作并向你的 AI 提问",
} as const;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

for (const language of ["en", "zh-CN"] as const) {
  test(`New note's tooltip says what a Mind is, in ${language}`, async () => {
    const { app, window } = await launchApp(dataDir, { examples: true });
    await openExample(window);
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, language);
    await leaveFirstOpen(window);
    await expect(window.getByTestId("new-tab").first()).toHaveAttribute(
      "title",
      new RegExp(`^${TOOLTIP[language]}`),
    );
    await app.close();
  });

  test(`the first empty Mind says it on its first line until something is written, and no later Mind does, in ${language}`, async () => {
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await newMind(window);
    await enterContent(window);
    const hint = window.getByTestId("end-hint");
    await expect(hint).toContainText(SENTENCE[language]);
    await window.keyboard.type("Tides");
    await expect(hint).toHaveCount(0);

    await newMind(window);
    await enterContent(window);
    await expect(hint).toHaveAttribute("data-place", "empty");
    await expect(hint).not.toContainText(SENTENCE[language]);

    // With no AI connected, its Ask puts the focus where one is connected.
    await pointAndClick(window, window.getByTestId("end-hint-ask"));
    await expect(window.getByTestId("note-ask-connect")).toBeFocused();
    await app.close();
  });
}
