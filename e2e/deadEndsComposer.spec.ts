import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  sizeAssistant,
  slideSelect,
  useLocalChatModel,
} from "./app";

// Belongs in List 2 (#4257): split from e2e/deadEnds.spec.ts during #4256 because it tests
// the old assistant composer's "@" scope picker and scope chip empty-Folder state.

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

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

const WORDS = {
  en: { empty: "Contracts", hint: "(empty)", chip: "· empty" },
  "zh-CN": { empty: "合同", hint: "（空）", chip: "· 空" },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`an empty Folder says it is empty in the picker and on its chip, one with Documents shows its count (${language})`, async () => {
    test.setTimeout(120_000);
    const words = WORDS[language];
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchApp(dataDir, {
      fakeChat: true,
      home: sources,
      assistantPanel: true,
    });
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    // Room for "· empty" whole beside the Folder's name: a narrower panel leaves it out first.
    await sizeAssistant(window, 480);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await window.evaluate(async (name) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.createLibraryGroup({ name, description: "" });
      const full = await core.createLibraryGroup({ name: "Coast", description: "" });
      const [document] = await core.listDocuments();
      if (document) await core.assignDocumentGroup(document.id, full.id);
    }, words.empty);
    await newMind(window);
    await window.getByTestId("mind-editor").click();
    await window.keyboard.press("ControlOrMeta+j");
    await window.keyboard.type("@");
    const choices = window.getByTestId("scope-choice");
    // The picker lists a Tag of that name in Chinese too: the Folder is the one asked for.
    const empty = choices
      .filter({ hasText: words.empty })
      .and(window.locator('[data-kind="folder"]'));
    await expect(empty).toHaveAttribute("data-empty", "true");
    await expect(empty.getByTestId("scope-choice-count")).toHaveText(words.hint);
    await expect(choices.filter({ hasText: "Coast" }).getByTestId("scope-choice-count")).toHaveText(
      "1",
    );
    await window.keyboard.type(words.empty);
    await window.keyboard.press("Enter");
    const chip = window.getByTestId("composer").getByTestId("scope-chip");
    await expect(chip.getByTestId("scope-chip-empty")).toHaveText(words.chip);
    await app.close();
  });
}

test("in Chinese, the built-in selection menu AI action that shortens is 精简", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    home: sources,
    assistantPanel: true,
  });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await setLanguage(window, "zh-CN");
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type("Penguins nest on the harbour cliffs.");
  const line = editor.locator(":scope > p").first();
  await slideSelect(window, line, "Penguins", { line, words: "cliffs." });
  const menu = window.getByTestId("selection-menu");
  await expect(menu.getByTestId("selection-action-shorten")).toContainText("精简");
  await app.close();
});
