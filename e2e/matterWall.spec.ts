import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openFolderInAll, openFromAll } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  paletteOffers,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

/** "· Undo" ends the undo line's last line of words, never alone on a line of its own. */
async function undoStaysWithItsWord(window: Page): Promise<void> {
  const message = await window.getByTestId("undo-message").boundingBox();
  const undo = await window.getByTestId("undo-action").boundingBox();
  if (!message || !undo) throw new Error("The undo line isn't shown.");
  const middle = undo.y + undo.height / 2;
  expect(middle).toBeGreaterThan(message.y + message.height - 16);
  expect(middle).toBeLessThan(message.y + message.height);
}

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

for (const language of ["en", "zh-CN"] as const) {
  test(`a Folder wall is visible and reversible (${language})`, async () => {
    const ownName = language === "en" ? "Client A lease.txt" : "客户甲租约.txt";
    const otherName = language === "en" ? "Client B lease.txt" : "客户乙租约.txt";
    await writeFile(join(sources, ownName), "Termination notice: 90 days.\n");
    await writeFile(join(sources, otherName), "Termination notice: 30 days.\n");
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 900, 800);
    await addDocuments(window, [join(sources, ownName), join(sources, otherName)]);
    const folderName = language === "en" ? "Client A" : "客户甲";
    const otherFolder = language === "en" ? "Client B" : "客户乙";
    const noteName = language === "en" ? "Client A note" : "客户甲笔记";
    await (await coreOf(window)).evaluate(
      async (core, names) => {
        const documents = await core.listDocuments();
        const own = documents.find((document) => document.name === names.own.replace(/\.txt$/, ""));
        const other = documents.find(
          (document) => document.name === names.other.replace(/\.txt$/, ""),
        );
        if (!own || !other) throw new Error("The leases weren't added.");
        const first = await core.createLibraryGroup({ name: names.folder, description: "" });
        const second = await core.createLibraryGroup({ name: names.otherFolder, description: "" });
        await core.assignDocumentGroup(own.id, first.id);
        await core.assignDocumentGroup(other.id, second.id);
      },
      { own: ownName, other: otherName, folder: folderName, otherFolder },
    );
    await newMind(window, { title: true });
    await nameMind(window, noteName);
    const mindId = await (await coreOf(window)).evaluate(
      async (core, names) => {
        const mind = (await core.listMinds()).find((each) => each.title === names.title);
        if (!mind) throw new Error("The Note wasn't made.");
        const folder = (await core.getLibrary()).groups.find((each) => each.name === names.folder);
        return { id: mind.id, folderId: folder?.id ?? null };
      },
      { title: noteName, folder: folderName },
    );
    await (await coreOf(window)).evaluate(async (core, moved) => {
      if (!moved.folderId) throw new Error("The Folder wasn't found.");
      await core.moveToFolder({ mindIds: [moved.id], folderId: moved.folderId });
    }, mindId);

    const folder = await openFolderInAll(window, folderName);
    await motionSettled(window);
    if (SCREENSHOTS)
      await window.screenshot({
        path: join(SCREENSHOTS, `matter-wall-before-${language}-900.png`),
      });
    await folder.getByTestId("folder-menu").click();
    const toggle = window.getByTestId("folder.keepInside");
    await expect(toggle).toHaveAttribute(
      "title",
      language === "en"
        ? "Its notes use only its Documents, and other notes don’t search them"
        : "其中的笔记只使用本文件夹的文档，其他笔记也不会搜索这些文档",
    );
    await expect(toggle).toHaveAttribute("role", "menuitemcheckbox");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(folder.getByTestId("folder-wall")).toBeVisible();
    await expect(window.getByTestId("undo-message")).toHaveText(
      language === "en"
        ? "“Client A” now keeps its work inside it"
        : "已开启“客户甲”只在本文件夹内工作",
    );
    // The lock says what the menu says, and the switch's own line is its tooltip.
    await expect(folder.getByTestId("folder-wall")).toHaveAttribute(
      "title",
      language === "en" ? "This Folder keeps its work inside it" : "只在本文件夹内工作",
    );
    // Back in the Note, the wall is active on its Folder in the core.
    await openFromAll(window, noteName);
    await expect(window.getByTestId("mind-editor")).toBeVisible();
    expect(
      await (await coreOf(window)).evaluate(
        async (core, name) =>
          (await core.getLibrary()).groups.find((each) => each.name === name)?.keepInside,
        folderName,
      ),
    ).toBe(true);
    await motionSettled(window);

    // "@" here offers this Folder's own Document, and greys the other Folder's once it has a wall.
    await (await coreOf(window)).evaluate(async (core, name) => {
      const folder = (await core.getLibrary()).groups.find((each) => each.name === name);
      if (!folder) throw new Error("The other Folder wasn't found.");
      await core.updateLibraryGroup(folder.id, { name, description: "", keepInside: true });
    }, otherFolder);
    const editor = window.getByTestId("mind-editor");
    await pointAndClick(window, editor);
    await window.keyboard.type("@");
    const choice = (file: string) =>
      window
        .getByTestId("scope-picker")
        .getByTestId("scope-choice")
        .filter({ hasText: file.replace(/\.txt$/, "") });
    await expect(choice(otherName)).toHaveAttribute("aria-disabled", "true");
    await expect(choice(ownName)).not.toHaveAttribute("aria-disabled");
    if (SCREENSHOTS)
      await window.screenshot({ path: join(SCREENSHOTS, `matter-wall-at-${language}.png`) });
    await pointAndClick(window, choice(otherName));
    await expect(window.getByTestId("scope-picker")).toBeVisible();
    await expect(editor.getByTestId("document-chip")).toHaveCount(0);
    await pointAndClick(window, choice(ownName));
    await expect(editor.getByTestId("document-chip")).toHaveText(ownName.replace(/\.txt$/, ""));

    for (const width of [900, 1600]) {
      await setWindowSize(app, window, width, 800);
      await undoStaysWithItsWord(window);
      if (SCREENSHOTS)
        await window.screenshot({
          path: join(SCREENSHOTS, `matter-wall-${language}-${width}.png`),
        });
    }

    await window.keyboard.press("Escape");
    await openFolderInAll(window, folderName);
    await folder.getByTestId("folder-menu").focus();
    expect(
      await paletteOffers(
        window,
        "folder.keepInside",
        language === "en" ? "Keep this Folder" : "只在本文件夹",
      ),
    ).toBe(1);
    await folder.getByTestId("folder-menu").click();
    await expect(window.getByTestId("folder.keepInside")).toHaveAttribute("aria-checked", "true");
    await window.getByTestId("folder.keepInside").click();
    await expect(folder.getByTestId("folder-wall")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(folder.getByTestId("folder-wall")).toBeVisible();
    await app.close();
  });
}
