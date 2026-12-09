import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { allItem, expectNoteCount, openAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  exampleRow,
  launchApp,
  newMind,
  openExample,
  openPageMenu,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * Where the examples are found and put away, now that the example Note holds no card or banner
 * (#3791): the example Note's own ⋯ offers the other examples and removing them, with Undo, and
 * the example's Documents stay reachable in All without its Note.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("the example's Documents stay reachable when its Mind is deleted after the User added files (#1944)", async () => {
  const sources = await createDataFolder();
  const notes = join(sources, "Harbour notes.md");
  await writeFile(notes, "# Harbour notes\n\nThe harbour master publishes the tide tables.\n");
  const { app, window } = await launchApp(dataDir, { examples: true });
  try {
    await assertNoBuiltInChatModel(window);
    await openExample(window);
    await setWindowSize(app, window, 1440, 900);
    await window.getByTestId("add-documents-input").setInputFiles([notes]);
    await openAll(window);
    await expect(allItem(window, "Harbour notes", false)).toBeVisible({ timeout: 20_000 });

    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const { mindId } = await bridge.getExamples();
      if (mindId) await bridge.deleteMind(mindId);
    });
    // The Note goes with its Mind; All still lists the example's own Documents, beside the
    // User's, until the User removes them: its folder is never a Folder (#3613).
    const exampleDocuments = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const examples = await bridge.getExamples();
      return (await bridge.listDocuments())
        .filter((doc) => doc.linkedFolderId === examples.linkedFolderId)
        .map((doc) => doc.name);
    });
    expect(exampleDocuments).toHaveLength(2);
    await expectNoteCount(window, 0);
    await openAll(window);
    for (const name of exampleDocuments) await expect(allItem(window, name, false)).toBeVisible();
    await expect(allItem(window, "Harbour notes", false)).toBeVisible();
    await expect(window.locator("[data-linked-folder-id]")).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataFolder(sources);
  }
});

const WORDS = {
  en: { more: "Try an example closer to your work:", remove: "Remove the examples" },
  "zh-CN": { more: "换一个和你工作更相关的示例：", remove: "移除示例" },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`an example Mind's page ⋯ offers the other examples and removing them, after an own Mind has been made, with Undo (${language}) (#1195)`, async () => {
    const { app, window } = await launchApp(dataDir, { examples: true });
    await assertNoBuiltInChatModel(window);
    await openExample(window);
    await setWindowSize(app, window, 900, 900);
    await setLanguage(window, language);
    await dismissChatSetup(window);
    const examples = exampleRow(window);

    await newMind(window);
    const own = await openPageMenu(window);
    await expect(own.getByTestId("examples-remove")).toHaveCount(0);
    await expect(own.getByTestId("example-more-link")).toHaveCount(0);
    await window.keyboard.press("Escape");

    await openAll(window);
    await pointAndClick(window, examples.first().getByTestId("all-open"));
    const menu = await openPageMenu(window);
    await expect(menu.getByTestId("example-more-link")).toHaveCount(4);
    await expect(menu).toContainText(WORDS[language].more);
    const remove = menu.getByTestId("examples-remove");
    await expect(remove).toHaveText(WORDS[language].remove);
    const rule = remove.locator("xpath=preceding-sibling::*[1]");
    await expect(rule).toBeEmpty();
    await expect(rule.locator("xpath=preceding-sibling::*[1]")).toHaveAttribute(
      "data-testid",
      "example-more-link",
    );
    const [groupsAt, removeAt, deleteAt] = await Promise.all([
      menu.getByTestId("example-more-link").last().boundingBox(),
      remove.boundingBox(),
      menu.getByTestId("mind.delete").boundingBox(),
    ]);
    expect(groupsAt && removeAt && deleteAt && groupsAt.y < removeAt.y).toBe(true);
    expect(removeAt && deleteAt && removeAt.y < deleteAt.y).toBe(true);

    await pointAndClick(window, menu.getByTestId("example-more-link").first());
    // Making the second example opens its Note once ready: All comes to the front after it.
    await expect(async () => {
      await openAll(window);
      await expect(examples).toHaveCount(2, { timeout: 1000 });
    }).toPass();
    await pointAndClick(window, examples.first().getByTestId("all-open"));
    const again = await openPageMenu(window);
    await pointAndClick(window, again.getByTestId("examples-remove"));
    await openAll(window);
    await expect(examples).toHaveCount(0);
    await expect(window.getByTestId("undo-line").getByTestId("undo-message")).toHaveText(
      language === "en" ? "Removed the examples" : "已移除示例",
    );
    await window.keyboard.press("ControlOrMeta+z");
    // Undo opens the example Note again once it is back: All comes to the front after it.
    await expect(async () => {
      await openAll(window);
      await expect(examples).toHaveCount(2, { timeout: 1000 });
    }).toPass();
    await app.close();
  });
}
